# ruff: noqa: T201 - this program's one job is to print the relay line
"""The lane printer: runs the commands of one relay step and prints one CRC-guarded line of what they reported.

A lane step runs `atelier_relay.py <blob id> <worktree> <step> <step arguments> <nonce> <crc>`, and the agent relays the
printed line unchanged. A value a command prints reaches a decision of the lane only through that line: a retyped or
edited line fails its CRC32, and the nonce ties it to the call that asked for it. The crc is the CRC32 of every argument
before it, joined by NUL; it is checked before the first command, so a mistyped argument ends the program before
anything runs. Only the printer sees the full output of a command: the line holds exit codes, cut error text and the few
values a decision reads, and leaves out each entry that equals its declared default (an agent that copies the line tends
to tidy such entries away, and the reader puts them back once the CRC passed).

A courier's steps (`cut`, its brief, and `judge`, the envelope of an Antigravity seat) run under the same CRC but print no
line: a refusal ends the courier's command chain non-zero, so no command runs on a brief the script did not write and no
verdict file is written from an envelope that is no clean verdict.
"""

from __future__ import annotations

import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import time
import urllib.parse
import uuid
import zlib
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from functools import cmp_to_key
from pathlib import Path

# scripts/build_lane.mjs bakes this block into the lane script as RELAY_SHARED, so each value that the printer and the
# lane script share has this one owner.
# BRIEF_START and BRIEF_END are the words that open the two marker lines around a courier prompt's brief, each followed by the brief's token.
# NO_BRIEF_RECORD and BRIEF_MISMATCH are the refusals of the cut step, which the lane script reads from a courier's error output.
# ERROR_LINE_BUDGET is the characters of error text one relay line carries, shared by its failed commands: the longest
# GitHub rate-limit answer to a run listing seen in the lane journals (533 characters, with the request id and the
# request URL) plus the longest refusal aco printed there (212 characters; aco's own cap is 200 and a forge's foreign
# text can pass it).
# PRINTER_BOUND_SECONDS is the time after which the printer stops retrying; it lies inside RELAY_ASK_TIMEOUT_SECONDS,
# the Bash timeout the relay agent is asked to run the command with.
# LAND_POLL_SECONDS is the time the land step waits for aco land, inside LAND_ASK_TIMEOUT_SECONDS, which is the Bash tool's maximum.
# defaults holds, per step, the value a key has when it reports nothing: exit code 0 with no error text or output, an
# empty list, no finding paths, a stored-runs view with nothing stored. A value with no declared default (`lane.follows`,
# the scope step's `claimed`, the fix step's `diff` entries) is always printed.
# relay-shared: begin
SHARED = json.loads("""
{
  "PRINTED_PATH_LIMIT": 50,
  "RELAY_TIMEOUT_EXIT_CODE": 124,
  "VERDICT_CHECK": "quality / verdict",
  "SONAR_CHECK": "quality / sonar",
  "RATE_LIMIT_WAIT_BOUND_SECONDS": 3600,
  "RATE_LIMIT_RESET_SKEW_SECONDS": 60,
  "RATE_LIMIT_SLEEP_SECONDS": 240,
  "ERROR_LINE_BUDGET": 745,
  "ERROR_CUT_MARKER": "...",
  "BRIEF_START": "BRIEF-START",
  "BRIEF_END": "BRIEF-END",
  "NO_BRIEF_RECORD": "no transcript record of this courier holds the brief between its two marker lines",
  "BRIEF_MISMATCH": "brief file differs from the brief the script wrote",
  "PRINTER_BOUND_SECONDS": 240,
  "RELAY_ASK_TIMEOUT_SECONDS": 300,
  "LAND_POLL_SECONDS": 570,
  "LAND_ASK_TIMEOUT_SECONDS": 600,
  "defaults": {
    "wait": {"exhausted":[],"quotas":[],"slept":0,"until":0},
    "open": {"body":{"code":0,"err":""},"list":{"code":0,"err":""},"item":{"code":0,"err":""},"create":{"code":0,"err":"","out":""},"check":{"code":0,"err":""},"unclosed_parent":""},
    "patch": {"body":{"code":0,"err":""},"patch":{"code":0,"err":""}},
    "branch": {"number":null,"branch":{"code":0,"err":"","out":""},"top":{"code":0,"err":"","out":""},"common":{"code":0,"err":"","out":""},"list":{"code":0,"err":""},"run":{"code":0,"err":"","out":""},"item":{"code":0,"err":""}},
    "scope": {"before":{"code":0,"err":"","out":""},"descends":{"code":0,"err":""},"attach":{"code":0,"err":"","out":""},"current":{"code":0,"err":"","out":""},"push":{"code":0,"err":"","out":""},"remote":{"code":0,"err":"","out":""},"head":{"code":0,"err":"","out":""},"behind":{"code":0,"err":""},"parents":{"code":0,"err":"","out":""},"second_parent_in_main":{"code":0,"err":"","out":""},"brief":{"code":0,"err":""},"surfaces":0},
    "begin": {"start":{"code":0,"err":""},"begin":{"code":0,"err":""},"lane":{"code":0,"err":"","approved":[],"gateRan":false,"lastGate":null,"lost":false,"ended":null,"started":null}},
    "show": {"lane":{"code":0,"err":"","approved":[],"gateRan":false,"lastGate":null,"lost":false,"ended":null,"started":null}},
    "add": {"end":{"code":0,"err":""},"add":{"code":0,"err":""}},
    "recording": {"add":{"code":0,"err":"","out":""}},
    "untree": {"remove":{"code":0,"err":"","out":""}},
    "sync": {"head":{"code":0,"err":"","out":""},"parents":{"code":0,"err":"","out":""},"main":{"code":0,"err":"","out":""},"conflict":{"code":0,"err":""}},
    "fix": {"head":{"code":0,"err":"","out":""},"parents":{"code":0,"err":"","out":""},"main":{"code":0,"err":"","out":""},"remote":{"code":0,"err":"","out":""},"diffall":{"code":0,"err":"","size":0},"tree":{"code":0,"err":"","out":""},"mergetree":{"code":0,"err":"","out":""},"merged":{"code":0,"err":""}},
    "checkout": {"run":{"code":0,"err":"","out":""}},
    "land": {"land":{"code":0,"err":""},"merged_head":{"code":0,"err":""}},
    "aftermath": {"item":{"code":0,"err":""},"edit":{"code":0,"err":""},"parentbody":{"code":0,"err":""},"brief":{"code":0,"err":""}},
    "ci": {"view":{"code":0},"check":{"code":0},"uncovered":"","runs":{"code":0},"rules":{"code":0},"changed":{"code":0},"headruns":{"code":0},"checks":{"code":0,"open":[]},"shared":[],"base_failed":{},"changed_index":[],"unclosed_parent":""}
  }
}
""")
# relay-shared: end

# Values only the printer needs.
# A git or gh call that fails with one of the untranslated (LC_ALL=C) network or rate-limit markers below, or an aco brief
# call whose stdout JSON has the reason unreachable, is run again after NETWORK_WAIT_SECONDS, at most NETWORK_RETRIES times
# and not once the run nears PRINTER_BOUND_SECONDS; each call gets CALL_TIMEOUT_SECONDS, at least CALL_TIMEOUT_FLOOR_SECONDS.
# The tests set the waits to zero.
NETWORK_WAIT_SECONDS = 30
NETWORK_RETRIES = 2
CALL_TIMEOUT_SECONDS = 60
CALL_TIMEOUT_FLOOR_SECONDS = 5
PRINTED_OUTPUT_LENGTH = 100
LAND_POLL_INTERVAL_SECONDS = 2
# The lines of aco land the land step relays in full: aco's notes, its line about a quality door it had to kill, and the sentence of a merge whose follow-up failed.
MERGED_PREFIX = "merged:"
INCOMPLETE_MERGE_PREFIX = "MERGED "
# A rerun that finds the pull request merged and released already names no merge commit.
RELEASED_MERGE_PREFIX = "LANDED pull request #"
MERGE_LINE_PREFIXES = (MERGED_PREFIX, INCOMPLETE_MERGE_PREFIX, RELEASED_MERGE_PREFIX)
# aco prints the sentence of a merge whose follow-up failed as an error, with its CLI prefix.
ERROR_PREFIX = "ERROR: "
# aco's refusal of a landing that closes its parent's last open child and not the parent (LAND-21 in aco's landing grammar);
# its --json answer names no reason of its own for it, so the sentence is what tells it apart.
UNCLOSED_PARENT_REFUSAL = re.compile(r"^REFUSED: pull request #\d+ closes the last open child of parent (\S+); close the parent too$", re.MULTILINE)
# A refusal is aco check's answer about the pull request; a read it could not finish prints `ERROR: ` instead.
REFUSAL_LINE = re.compile(r"^REFUSED: ", re.MULTILINE)
MERGE_COMMIT = re.compile(rf"^(?:{MERGED_PREFIX} |{INCOMPLETE_MERGE_PREFIX}pull request #\d+ as )([^\s;]+)", re.MULTILINE)
RELAYED_LAND_PREFIXES = ("freed:", "next:", "trunk:", "worktree:", "hint:", "uncovered:", "reinstall:", "quality merge was killed ", *MERGE_LINE_PREFIXES)
# aco land runs detached, in a session of its own, so a bound that ends the printer leaves it running; its output and then its exit code land in the kept files.
DETACHED_LAND = '(aco land "$1" --head "$2" >"$3" 2>&1; echo $? >"$4.tmp"; mv "$4.tmp" "$4") </dev/null >/dev/null 2>&1 &'
FULL_SHA = re.compile(r"[0-9a-f]{40}")
REMOTE_PREFIX = "origin/"
MAIN_REF = REMOTE_PREFIX + "main"
NETWORK_REFUSAL = re.compile("Could not resolve host|Failed to connect to|check your internet connection or https://githubstatus.com")
# The wait step's cheapest real call per quota the lane uses, by GitHub's name of the quota: the answer's headers hold the quota's state, and --silent drops its body.
RATE_PROBES: dict[str, tuple[str, ...]] = {
    "core": ("gh", "api", "-i", "--silent", "user"),
    "graphql": ("gh", "api", "-i", "--silent", "graphql", "-f", "query={viewer{login}}"),
}
RATE_LIMIT_REFUSAL = re.compile("API rate limit already exceeded|API rate limit exceeded|secondary rate limit|rate limit is reached")
PLAIN_ARGUMENT = r"(?!-)[\s\S]*"
# A failed-test line of a log, and what follows the test name on it: pytest's message, node's TAP comment and spec duration.
FAILED_TEST_LINES = (
    (re.compile(r"FAILED (.+)"), re.compile(" - ")),
    (re.compile(r"not ok \d+ - (.+)"), re.compile(" # ")),
    (re.compile("\u2716 (.+)"), re.compile(r" \(\d[\d.]*ms\)$")),
)
ANSI_COLOUR = re.compile(r"\x1b\[[0-9;]*m")
# A command whose failure ends the commands after it: the commands that follow read what these produced.
GATE_COMMANDS = ("body", "view", "start", "end", "begin", "list", "create")
# The steps whose command is an `aco lane-record` write, whose `--json` answer names its outcome by a `reason` token. Their lines carry no output:
# the lane decides on the exit code and the reason, and an agent shown aco's answer in the line tends to return that in the line's place.
LANE_RECORD_WRITES = frozenset(("begin", "add"))
# The commands whose output is not printed: their exit code and error text say what a decision needs.
UNPRINTED_OUTPUT = frozenset(("brief", "view", "check", "checks", "rules", "runs", "log", "door", "changed", "headruns", "lane", "rate", "conflict", "merged", "item", "list", "descends", "behind", "body", "land", "merged_head", "edit", "parentbody"))
# The outputs printed whole, never cut: a path the lane runs a command in.
WHOLE_OUTPUT = frozenset(("common",))
# The installed plugin's lane script and the line of it that names its build (scripts/build_lane.mjs writes it).
INSTALLED_PLUGIN = "atelier@atelier"
INSTALLED_LANE_SCRIPT = Path("workflows") / "lane.js"
LANE_BUILD_LINE = re.compile(r"^const LANE_BUILD = '([0-9a-f]+)'$", re.MULTILINE)
# The pairs of quotation marks an operator's word may stand between in an item body.
QUOTATION_MARKS = (('"', '"'), ("„", "“"), ("“", "”"))

Command = tuple[str, ...]
# A value parsed from JSON, of any shape. The narrowings below raise TypeError for a value of another shape.
type Json = None | bool | int | float | str | list[Json] | dict[str, Json]
type Scalar = None | bool | int | float | str


def object_of(value: Json) -> dict[str, Json]:
    if not isinstance(value, dict):
        raise TypeError(f"expected a JSON object, not {type(value).__name__}")
    return value


def array_of(value: Json) -> list[Json]:
    if not isinstance(value, list):
        raise TypeError(f"expected a JSON array, not {type(value).__name__}")
    return value


def objects_of(value: Json) -> list[dict[str, Json]]:
    """The objects of a JSON array; an empty object or string holds none."""
    if not isinstance(value, list | dict | str):
        raise TypeError(f"expected a JSON array of objects, not {type(value).__name__}")
    return [object_of(item) for item in value]


def collection_of(value: Json) -> list[Json] | dict[str, Json] | str:
    """What a membership test reads: a list, an object's keys or a string's characters."""
    if not isinstance(value, list | dict | str):
        raise TypeError(f"expected a JSON collection, not {type(value).__name__}")
    return value


def scalar_of(value: Json) -> Scalar:
    """The value when it is no list or object, so it can key a dict."""
    if isinstance(value, list | dict):
        raise TypeError(f"expected a JSON scalar, not {type(value).__name__}")
    return value


def number_of(value: Json) -> int | float:
    if not isinstance(value, int | float):
        raise TypeError(f"expected a JSON number, not {type(value).__name__}")
    return value


def text_of(value: Json) -> str:
    if not isinstance(value, str):
        raise TypeError(f"expected a JSON string, not {type(value).__name__}")
    return value


def int_of(value: Json) -> int:
    if not isinstance(value, int):
        raise TypeError(f"expected a JSON integer, not {type(value).__name__}")
    return value


@dataclass(frozen=True)
class Outcome:
    """What a command did; `unreachable` marks a call the network, the forge's rate limit or the time limit refused."""

    process: subprocess.CompletedProcess[str]
    unreachable: bool = False

    @property
    def returncode(self) -> int:
        return self.process.returncode

    @property
    def stdout(self) -> str:
        return self.process.stdout

    @property
    def stderr(self) -> str:
        return self.process.stderr

    @property
    def rate_limited(self) -> bool:
        return self.unreachable and bool(RATE_LIMIT_REFUSAL.search(self.stderr))


Ran = dict[str, Outcome]
# The commands of a step: each a name with its command, or a function of what ran before it that returns the command.
Plan = tuple[tuple[str, Command | Callable[[Ran], Command]], ...]


def stand_in(command: Command, returncode: int, stderr: str) -> subprocess.CompletedProcess[str]:
    """The process of a command that did not run to its end."""
    return subprocess.CompletedProcess(command, returncode, "", stderr)


def reason_of(stdout: str) -> str | None:
    """The `reason` token of an aco `--json` answer, success or refusal; `None` when the output is no such object (a timeout, a missing aco)."""
    try:
        reason = json.loads(stdout)["reason"]
    except (ValueError, LookupError, TypeError):
        return None
    return reason if isinstance(reason, str) else None


def is_refused(command: Command, process: subprocess.CompletedProcess[str]) -> bool:
    """Whether the call was refused for a reason a retry or a wait can end; a quota probe's rate limit refusal is its answer."""
    if RATE_LIMIT_REFUSAL.search(process.stderr):
        return command not in RATE_PROBES.values()
    if command[:2] == ("aco", "brief"):
        return reason_of(process.stdout) == "unreachable"
    return bool(NETWORK_REFUSAL.search(process.stderr))


class Commands:
    """Runs the step's commands inside the printer's time bound, retrying a refused call a bounded number of times."""

    def __init__(self, directory: str, named: str | None = None) -> None:
        self.directory = directory
        self.worktree_names = list(dict.fromkeys([directory, named or directory]))
        self.started = time.monotonic()
        self.retries = 0

    def elapsed(self) -> float:
        return time.monotonic() - self.started

    def restart_clock(self) -> None:
        """Starts the printer's bound again, for the commands that follow a wait of their own."""
        self.started = time.monotonic()

    def call(self, command: Command) -> Outcome:
        while True:
            budget = SHARED["PRINTER_BOUND_SECONDS"] - self.elapsed()
            try:
                process = subprocess.run(  # noqa: S603 - the commands are fixed words and arguments the lane built under the CRC and run without a shell
                    command,
                    capture_output=True,
                    text=True,
                    check=False,
                    env={**os.environ, "LC_ALL": "C"},
                    cwd=self.directory,
                    timeout=max(CALL_TIMEOUT_FLOOR_SECONDS, min(CALL_TIMEOUT_SECONDS, budget)),
                )
            except subprocess.TimeoutExpired:
                return Outcome(stand_in(command, SHARED["RELAY_TIMEOUT_EXIT_CODE"], "timed out: " + command[0]), unreachable=True)
            if process.returncode == 0 or not is_refused(command, process):
                return Outcome(process)
            if self.retries >= NETWORK_RETRIES or self.elapsed() + NETWORK_WAIT_SECONDS >= SHARED["PRINTER_BOUND_SECONDS"]:
                return Outcome(process, unreachable=True)
            self.retries += 1
            time.sleep(NETWORK_WAIT_SECONDS)

    def run(self, *command: str) -> Outcome:
        if shutil.which(command[0]):
            return self.call(command)
        return Outcome(stand_in(command, 127, "not found: " + command[0]))


# --- the commands of each step: pairs of a name and a command, or a function of what ran so far that returns it ---


def target(repository: str) -> Command:
    return ("-R", repository) if repository else ()


def api(repository: str) -> str:
    return "repos/" + (repository or "{owner}/{repo}")


def viewed(ran: Ran, key: str) -> str:
    return json.loads(ran["view"].stdout)[key]


def opened(ran: Ran) -> list[dict[str, Json]]:
    listed = ran["list"]
    return json.loads(listed.stdout) if listed.returncode == 0 and listed.stdout.strip() else []


def number(ran: Ran) -> Json:
    if "create" not in ran:
        return None
    created = [int(found) for found in re.findall(r"/pull/(\d+)", ran["create"].stdout)]
    return next(iter([pull["number"] for pull in opened(ran)] + created), None)


def titled(ran: Ran) -> bool:
    return ran["item"].returncode == 0 and bool(ran["item"].stdout.strip())


def posts_body(ran: Ran) -> bool:
    """Whether the open step creates a pull request, and so posts its body file."""
    return not opened(ran) and titled(ran)


def patch_commands(pull: str, repository: str, file: str) -> Plan:
    return (("patch", ("gh", "api", "--method", "PATCH", f"{api(repository)}/pulls/{pull}", "--field", f"body=@{file}", "--jq", ".number")),)


def open_pulls_command(branch: str, repository: str) -> Command:
    return ("gh", "pr", "list", "--head", branch, "--state", "open", "--json", "number", *target(repository))


def open_commands(item: str, branch: str, repository: str, file: str) -> Plan:
    def create(ran: Ran) -> Command:
        if not posts_body(ran):
            return ("true",)
        return ("gh", "pr", "create", "--head", branch, "--title", ran["item"].stdout.strip(), "--body-file", file, *target(repository))

    return (
        ("list", open_pulls_command(branch, repository)),
        ("item", ("gh", "api", api(repository) + "/issues/" + item, "--jq", ".title")),
        ("create", create),
        ("check", lambda ran: ("aco", "check", str(number(ran))) if number(ran) else ("true",)),
    )


def branch_commands(item: str, repository: str, word: str) -> Plan:
    def list_pulls(ran: Ran) -> Command:
        branch = ran["branch"].stdout.strip()
        return open_pulls_command(branch, repository) if branch else ("true",)

    commands = (
        ("branch", ("git", "branch", "--show-current")),
        ("top", ("git", "rev-parse", "--show-toplevel")),
        ("common", ("git", "rev-parse", "--path-format=absolute", "--git-common-dir")),
        ("list", list_pulls),
    )
    if not word:
        return commands
    return (*commands, ("item", ("gh", "api", api(repository) + "/issues/" + item, "--jq", ".body")))


def scope_commands(item: str, branch: str) -> Plan:
    def attach(ran: Ran) -> Command:
        detached_at_descendant = not ran["before"].stdout.strip() and not ran["descends"].returncode
        return ("git", "checkout", "-B", branch, "HEAD") if detached_at_descendant else ("true",)

    def push(ran: Ran) -> Command:
        return ("git", "push", "origin", branch) if ran["current"].stdout.strip() == branch else ("true",)

    return (
        ("before", ("git", "branch", "--show-current")),
        ("descends", ("git", "merge-base", "--is-ancestor", "refs/heads/" + branch, "HEAD")),
        ("attach", attach),
        ("current", ("git", "branch", "--show-current")),
        ("push", push),
        ("remote", ("git", "rev-parse", REMOTE_PREFIX + branch)),
        ("head", ("git", "rev-parse", "HEAD")),
        ("behind", ("git", "merge-base", "--is-ancestor", "HEAD", REMOTE_PREFIX + branch)),
        ("parents", ("git", "rev-parse", "HEAD^@")),
        ("second_parent_in_main", ("git", "merge-base", "--is-ancestor", "HEAD^2", MAIN_REF)),
        ("brief", ("aco", "brief", item, "--json")),
    )


def show_commands(item: str, _run: str) -> Plan:
    return (("lane", ("aco", "lane-record", "show", item, "--json")),)


def begin_commands(item: str, run: str, *ref: str) -> Plan:
    def begin(ran: Ran) -> Command:
        start_tip = ("--start-tip", ran["start"].stdout.strip()) if ref else ()
        return ("aco", "lane-record", "begin", item, "--run", run, "--json", *start_tip)

    start = (("start", ("git", "rev-parse", "--verify", ref[0] + "^{commit}")),) if ref else ()
    return (*start, ("begin", begin), *show_commands(item, run))


def add_commands(item: str, file: str, run: str, ref: str, *stages: str) -> Plan:
    def add(ran: Ran) -> Command:
        return ("aco", "lane-record", "add", item, file, "--run", run, "--json", "--end-tip", ran["end"].stdout.strip(), "--ran", *stages)

    return (("end", ("git", "rev-parse", "--verify", ref + "^{commit}")), ("add", add))


def sync_commands() -> Plan:
    return (
        ("head", ("git", "rev-parse", "HEAD")),
        ("parents", ("git", "rev-parse", "HEAD^@")),
        ("main", ("git", "merge-base", "--is-ancestor", MAIN_REF, "HEAD")),
        ("conflict", ("git", "-c", "core.quotePath=false", "merge-tree", "--write-tree", "--name-only", "--no-messages", "HEAD", MAIN_REF)),
    )


def fix_commands(start: str, paths: str, branch: str) -> Plan:
    diffed = decoded_paths(paths)
    history = ("git", "log", "-p", "--first-parent", "--remerge-diff", "--format=", f"{start}..HEAD")
    return (
        *sync_commands()[:3],
        ("remote", ("git", "rev-parse", REMOTE_PREFIX + branch)),
        *((f"diff{index}", (*history, "--", path)) for index, path in enumerate(diffed)),
        ("diffall", history),
        ("tree", ("git", "rev-parse", "HEAD^{tree}")),
        ("mergetree", ("git", "merge-tree", "--write-tree", "HEAD^1", "HEAD^2")),
        ("merged", ("git", "-c", "core.quotePath=false", "log", "--first-parent", "--merges", "--remerge-diff", "--name-only", "--format=", f"{start}..HEAD")),
    )


def ci_commands(pull: str, repository: str, _paths: str) -> Plan:
    pulls = api(repository) + "/pulls/" + pull
    return (
        ("view", ("gh", "api", pulls, "--jq", "{headRefOid:.head.sha,baseRefName:.base.ref,baseRepo:.base.repo.full_name}")),
        ("changed", ("gh", "api", pulls + "/files", "--paginate", "--slurp")),
        ("headruns", lambda ran: ("gh", "run", "list", "--commit", viewed(ran, "headRefOid"), "--json", "status,name", "--limit", "100", *target(repository))),
        ("checks", ("gh", "pr", "checks", pull, "--json", "name,bucket,link", *target(repository))),
        ("check", ("aco", "check", pull)),
        ("rules", lambda ran: ("gh", "api", api(repository) + "/rules/branches/" + viewed(ran, "baseRefName"))),
        ("runs", lambda ran: ("gh", "api", api(repository) + "/commits/" + viewed(ran, "baseRefName") + "/check-runs", "--paginate", "--slurp")),
    )


def wait_commands(until: str, _pause: str) -> Plan:
    """The probes, or no command at all once a time to wait for is known."""
    return () if int(until) else tuple(RATE_PROBES.items())


REMOVE_TREES_SCRIPT = (
    'failed=0; git worktree list --porcelain | while read -r key path; do '
    'case "$key:$path" in "worktree:$1"*) git worktree remove --force "$path" || exit 1;; esac; done || failed=1; '
    'git worktree prune; exit $failed'
)


def untree_commands(prefix: str) -> Plan:
    """The tester's trees: every worktree whose path starts with the prefix is removed and the registrations of vanished ones pruned; the prefix reaches the script as an argument, never as shell text."""
    return (("remove", ("sh", "-c", REMOVE_TREES_SCRIPT, "sh", prefix)),)


def checkout_commands(*_arguments: str) -> Plan:
    """The primary checkout a landing of the pull request kept: it reads no command's answer, only the kept file."""
    return ()


def land_commands(pull: str, tip: str, _scratch: str, repository: str, _run: str) -> Plan:
    """The landing, which `run_landing` runs through the kept files, and then the head, merge commit and repository name of the pull request as GitHub holds them once aco merged it."""
    merged_head = ("gh", "api", f"{api(repository)}/pulls/{pull}", "--jq", ".head.sha, .merge_commit_sha, .base.repo.full_name")
    return (("land", ("aco", "land", pull, "--head", tip)), ("merged_head", lambda ran: merged_head if holds_merge(ran["land"].stdout) else ("true",)))


def parent_of(ran: Ran) -> Json:
    return object_of(parsed(ran, "item") or {}).get("parent")


def is_foreign(parent: Json) -> bool:
    """aco names a parent in another repository `OWNER/REPO#<n>` and one in this repository by an id."""
    return "/" in collection_of(parent)


def aftermath_commands(item: str, _name: str, sentence: str, _foreign_name: str, foreign_sentence: str) -> Plan:
    """The item's parent and state, the sentence appended to the parent's now, the parent's body (for its next) and the claim. A parent in another repository gets nothing appended when the foreign sentence is empty, this repository's name being unread."""

    def for_parent(command: Callable[[str], Command]) -> Callable[[Ran], Command]:
        return lambda ran: command(text_of(parent)) if (parent := parent_of(ran)) else ("true",)

    def append(parent: str) -> Command:
        appended = foreign_sentence if is_foreign(parent) else sentence
        return ("aco", "item", "edit", parent, "--now-append", appended) if appended else ("true",)

    return (
        ("item", ("aco", "item", "show", item, "--json")),
        ("edit", for_parent(append)),
        ("parentbody", for_parent(lambda parent: ("aco", "item", "show", parent, "--json"))),
        ("brief", ("aco", "brief", item, "--json")),
    )


def recording_commands(file: str) -> Plan:
    return (("add", ("aco", "recording", "add", file)),)


STEP_COMMANDS: dict[str, Callable[..., Plan]] = {
    "wait": wait_commands,
    "open": open_commands,
    "patch": patch_commands,
    "branch": branch_commands,
    "scope": scope_commands,
    "begin": begin_commands,
    "show": show_commands,
    "recording": recording_commands,
    "untree": untree_commands,
    "add": add_commands,
    "sync": sync_commands,
    "fix": fix_commands,
    "ci": ci_commands,
    "checkout": checkout_commands,
    "land": land_commands,
    "aftermath": aftermath_commands,
}


def decoded_paths(argument: str) -> list[str]:
    return [urllib.parse.unquote(path) for path in argument.split(",") if path]


def command_argument(argument: str) -> str:
    """The argument unchanged when it is a plain word; a command reads one that starts with a dash as its own option, so the printer ends before one runs."""
    if not re.fullmatch(PLAIN_ARGUMENT, argument):
        sys.exit(f"an argument starts with a dash: {argument}")
    return argument


def local_path_pattern(root: str, ending: str = r"(?![\w-]|\.\w)") -> re.Pattern[str]:
    """The root as a whole path prefix: it starts a path (or a file:// URL) and, unless another ending is named, ends at a separator or the end of a name."""
    return re.compile(r"(?:(?<![\w./-])|(?<=file://))" + re.escape(root.rstrip("/")) + ending)


def local_path_patterns(scratch: str, temporary: str) -> list[re.Pattern[str]]:
    """What a public text never names: the operator's home and the lane's scratch, bare or not, and a path beneath the system temporary directory, whose bare name says nothing about this machine."""
    # Slashes followed only by punctuation and closing marks up to a space or the line's end name no entry.
    beneath = r"(?=/+(?!/|[.,;:!?'\"`)\]}>”“‘’»«›‹…]*(?:\s|$)))"
    held = [(os.path.expanduser("~"),), (scratch,), (temporary, beneath), (os.path.realpath(temporary), beneath)]
    return [local_path_pattern(root, *ending) for root, *ending in held if root.rstrip("/")]


def first_local_path_line(text: str, patterns: list[re.Pattern[str]]) -> str | None:
    return next((f"line {number}: {line.strip()}" for number, line in enumerate(text.splitlines(), 1) if any(pattern.search(line) for pattern in patterns)), None)


def repository_relative(text: str, worktrees: list[str]) -> str:
    for worktree in worktrees:
        root = "(?:file://)?" + local_path_pattern(worktree).pattern
        text = re.sub(root + "/?", ".", re.sub(root + "/(?=[\\w.-])", "", text))
    return text


def screened_body(file: str, worktrees: list[str], temporary: str) -> Outcome:
    """The check before the lane posts a pull request body: a worktree path becomes repository-relative in the file, and any other local path refuses the body, naming its line."""
    with open(file, encoding="utf-8") as body:
        text = body.read()
    relative = repository_relative(text, worktrees)
    leak = first_local_path_line(relative, local_path_patterns(os.path.dirname(os.path.abspath(file)), temporary))
    if leak:
        return Outcome(stand_in(("screen", file), 1, leak))
    if relative != text:
        with open(file, "w", encoding="utf-8") as body:
            body.write(relative)
    return Outcome(stand_in(("screen", file), 0, ""))


def failed_gate(ran: Ran) -> bool:
    return any(ran[gate].returncode for gate in GATE_COMMANDS if gate in ran)


# The steps that post a pull request body, each with the position of its body file among its arguments; the lane is the one poster, and both screen the file first.
BODY_FILE_ARGUMENT = {"open": 3, "patch": 2}


def posts_screened_body(step: str, name: str, ran: Ran) -> bool:
    """Whether the command about to run posts the pull request body file, which the screen must have passed."""
    if failed_gate(ran):
        return False
    return (step == "open" and name == "create" and posts_body(ran)) or (step == "patch" and name == "patch")


def holds_merge(output: str) -> bool:
    """Whether aco land's output says the pull request is merged: its `merged:` line, the sentence of a merge whose follow-up failed, or `LANDED pull request #<n> already`."""
    return any(line.startswith(MERGE_LINE_PREFIXES) for line in land_lines(output))


def land_lines(output: str) -> list[str]:
    """The lines of aco land's output without the prefix aco gives an error."""
    return [line.removeprefix(ERROR_PREFIX) for line in output.splitlines()]


def last_error_line(output: str) -> str:
    lines = [line for line in output.splitlines() if line.strip()]
    return next((line for line in reversed(lines) if line.startswith("ERROR")), lines[-1] if lines else "")


@dataclass(frozen=True)
class KeptLanding:
    """aco land's output and, once it has ended, its exit code, kept under the lane's scratch directory by pull request and head, so every read of one landing sees the one run. Beside them stay the checkout aco land ran in, which a later landing run takes once aco has removed the lane's worktree, and the landing run that started it."""

    output_file: Path
    code_file: Path
    checkout_link: Path
    run_file: Path

    @classmethod
    def of(cls, pull: str, tip: str, scratch: str) -> KeptLanding:
        if not pull.isdigit() or not FULL_SHA.fullmatch(tip):
            sys.exit(f"a landing names a pull request number and a full head sha: {pull} {tip}")
        name = Path(scratch) / f"land-{pull}-{tip}"
        return cls(Path(f"{name}.out"), Path(f"{name}.code"), Path(f"{name}.checkout"), Path(f"{name}.run"))

    def finished(self) -> bool:
        return self.code_file.exists()

    def output(self) -> str:
        return self.output_file.read_text(encoding="utf-8", errors="replace") if self.output_file.exists() else ""

    def run(self) -> str:
        return self.run_file.read_text(encoding="utf-8") if self.run_file.exists() else ""

    def checkout(self) -> str | None:
        """The checkout the landing ran in while it still exists: the kept link dangles once aco removed it."""
        return os.readlink(self.checkout_link) if self.checkout_link.is_dir() else None

    def clear(self) -> None:
        """Removes a finished landing's files; the landing run whose rename of the code file succeeds is the one that clears, so two runs that read the same refusal never clear what the other one started afresh."""
        claimed = self.code_file.with_name(f"{self.code_file.name}.{uuid.uuid4().hex}")
        try:
            self.code_file.rename(claimed)
        except FileNotFoundError:
            return
        claimed.unlink()
        self.output_file.unlink(missing_ok=True)

    def date(self) -> str:
        return time.strftime("%Y-%m-%d", time.localtime(self.code_file.stat().st_mtime))

    def start(self, directory: str, pull: str, tip: str, run: str) -> None:
        """Starts aco land unless this landing already has an output file: another read started it, or it ended and merged."""
        try:
            os.close(os.open(self.output_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY))
        except FileExistsError:
            return
        self.checkout_link.unlink(missing_ok=True)
        self.checkout_link.symlink_to(os.path.realpath(directory))
        self.run_file.write_text(run, encoding="utf-8")
        subprocess.run(  # noqa: S603 - the arguments are fixed words plus a checked pull request and head and the scratch files of the lane
            ["/bin/sh", "-c", DETACHED_LAND, "sh", pull, tip, str(self.output_file), str(self.code_file)],
            check=False,
            cwd=directory,
            env={**os.environ, "LC_ALL": "C"},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )

    def wait(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while not self.finished() and time.monotonic() < deadline:
            time.sleep(LAND_POLL_INTERVAL_SECONDS)

    def outcome(self, command: Command) -> Outcome:
        if not self.finished():
            return Outcome(stand_in(command, SHARED["RELAY_TIMEOUT_EXIT_CODE"], f"still running: {command[0]} {command[1]}"))
        code = int(self.code_file.read_text())
        output = self.output()
        return Outcome(subprocess.CompletedProcess(command, code, output, last_error_line(output) if code else ""))


def run_landing(command: Command, rest: list[str], commands: Commands) -> Outcome:
    """Reads the landing of the pull request at the head, starting aco land when this landing has none (or only a refusal an earlier landing run left, which merged nothing), and waits for it up to the poll bound."""
    pull, tip, _, _, run = rest[:5]
    landing = KeptLanding.of(*rest[:3])
    if landing.finished() and not holds_merge(landing.output()) and landing.run() != run:
        landing.clear()
    landing.start(commands.directory, pull, tip, run)
    landing.wait(SHARED["LAND_POLL_SECONDS"])
    commands.restart_clock()
    return landing.outcome(command)


# The step and command that run through the kept files instead of the call that waits for one answer.
LANDING_COMMAND = ("land", "land")


# The steps that open a lane run: each names it by a fresh id, which the land step keeps beside aco's output, and reports the lane.js the plugin has installed.
RUN_STEPS = ("branch", "checkout")


def run_step_commands(step: str, rest: list[str], commands: Commands) -> Ran:
    """Runs the step's commands in order, each after the ones it reads from; a failed gate command ends the run."""
    ran: Ran = {}
    if step in RUN_STEPS:
        ran["run"] = Outcome(subprocess.CompletedProcess(("uuid",), 0, uuid.uuid4().hex, ""))
    for name, command in STEP_COMMANDS[step](*rest):
        if posts_screened_body(step, name, ran):
            ran["body"] = screened_body(rest[BODY_FILE_ARGUMENT[step]], commands.worktree_names, tempfile.gettempdir())
        if failed_gate(ran):
            continue
        resolved = command(ran) if callable(command) else command
        if (step, name) == LANDING_COMMAND:
            ran[name] = run_landing(resolved, rest, commands)
        else:
            ran[name] = commands.run(*resolved)
    return ran


def claude_configuration() -> Path:
    """Claude Code's configuration directory: the one CLAUDE_CONFIG_DIR names, else ~/.claude."""
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")


# --- the courier's brief ---

TRANSCRIPT_PATTERN = "projects/*/*/subagents/workflows/*/agent-*.jsonl"
TRANSCRIPT_MAX_AGE_SECONDS = 3600


def brief_checksum(content: bytes) -> str:
    """The CRC32 over the words of the brief: the Workflow runtime indents every line of a computed prompt and a model retyping the text adds blank lines, and neither changes what the reader sees."""
    return f"{zlib.crc32(b' '.join(content.split())):08x}"


def recent_transcripts() -> list[str]:
    """The transcripts of the workflow agents that changed within the hour, newest first; a head session's transcript lies one level up and is never read."""
    found = glob.glob(os.path.join(glob.escape(str(claude_configuration())), TRANSCRIPT_PATTERN))
    return sorted((path for path in found if time.time() - os.path.getmtime(path) < TRANSCRIPT_MAX_AGE_SECONDS), key=os.path.getmtime, reverse=True)


def transcript_contents(path: str, start_marker: str) -> Iterator[Json]:
    """The content of each record of the transcript that mentions the start marker; a line that is not JSON, the host still writing it, is skipped."""
    with open(path, encoding="utf-8") as lines:
        for line in lines:
            if start_marker not in line:
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            yield object_of(object_of(record).get("message") or {}).get("content")


def cut_brief(token: str, file: str, checksum: str) -> None:
    """Cuts the brief out of the courier's own transcript, so no model copies it, and writes it to the file when its checksum is the script's.

    The marker lines are built from the token and count only as whole lines, so the courier's command and a brief that mentions a marker never match; the host indents every line of a prompt, which dedent removes.
    """
    start_marker, end_marker = (f"{SHARED[word]} {token}" for word in ("BRIEF_START", "BRIEF_END"))
    pattern = re.compile("^[ \t]*" + re.escape(start_marker) + "[ \t]*\n(.*?)\n[ \t]*" + re.escape(end_marker) + "[ \t]*$", re.MULTILINE | re.DOTALL)
    cuts = [
        found.group(1)
        for path in recent_transcripts()
        for content in transcript_contents(path, start_marker)
        if isinstance(content, str) and (found := pattern.search(content))
    ]
    if not cuts:
        sys.exit(SHARED["NO_BRIEF_RECORD"])
    os.makedirs(os.path.dirname(file), exist_ok=True)
    with open(file, "w", encoding="utf-8") as written:
        written.write(textwrap.dedent(cuts[0]) + "\n")
    if brief_checksum(Path(file).read_bytes()) != checksum:
        sys.exit(SHARED["BRIEF_MISMATCH"])


# --- the courier's judge of an Antigravity envelope ---

SCHEMA_KINDS: dict[str, type] = {"object": dict, "array": list, "string": str, "boolean": bool}


def satisfies(value: Json, shape: dict[str, Json]) -> bool:
    """Whether the value holds the verdict schema in the parts it uses: types, enums, closed objects with their required keys and array items."""
    if not isinstance(value, SCHEMA_KINDS[text_of(shape["type"])]) or value not in array_of(shape.get("enum", [value])):
        return False
    if isinstance(value, dict):
        properties = object_of(shape["properties"])
        return set(map(text_of, array_of(shape["required"]))) <= set(value) <= set(properties) and all(satisfies(value[key], object_of(properties[key])) for key in value)
    if isinstance(value, list):
        return all(satisfies(item, object_of(shape["items"])) for item in value)
    return True


def judge_envelope(envelope_file: str, out_file: str, schema_file: str) -> None:
    """Writes the verdict of the envelope to the out file only for a SUCCESS status, no denied action and a structured_output that holds the schema.

    Fail closed: any other envelope, and a file that cannot be read or parsed, ends non-zero and writes nothing.
    """
    envelope = object_of(json.loads(Path(envelope_file).read_text(encoding="utf-8")))
    schema = object_of(json.loads(Path(schema_file).read_text(encoding="utf-8")))
    verdict = envelope.get("structured_output")
    if envelope.get("status") != "SUCCESS" or envelope.get("denied_actions") or not satisfies(verdict, schema):
        sys.exit(f"the envelope is no clean verdict: status={envelope.get('status')} denied_actions={envelope.get('denied_actions')}")
    Path(out_file).write_text(json.dumps(verdict), encoding="utf-8")


SILENT_STEPS: dict[str, Callable[..., None]] = {"cut": cut_brief, "judge": judge_envelope}


# --- the values of the printed line ---


def plain(line: str) -> str:
    return ANSI_COLOUR.sub("", line)


def error_text(name: str, outcome: Outcome) -> str:
    """The error lines of a command, colours removed; the door's own errors are those marked `error:`, any other command's all but git's hints."""
    kept = (line for line in map(plain, outcome.stderr.splitlines()) if (line.startswith("error:") if name == "door" else not line.startswith("hint:")))
    return " ".join(kept)


def printed_output(name: str, outcome: Outcome) -> str:
    """The output a line carries for a command: whole where the lane needs all of it, else cut at the printed limit."""
    return outcome.stdout.strip()[: None if name in WHOLE_OUTPUT else PRINTED_OUTPUT_LENGTH]


def command_values(step: str, ran: Ran) -> dict[str, Json]:
    values: dict[str, Json] = {}
    for name, outcome in ran.items():
        value: dict[str, Json] = {"code": outcome.returncode}
        error = error_text(name, outcome)
        if (error or step != "ci") and (name != "log" or outcome.returncode):
            value["err"] = error
        if step in LANE_RECORD_WRITES and name == step and (reason := reason_of(outcome.stdout)):
            value["reason"] = reason
        if name.startswith("diff"):
            value["size"] = len(outcome.stdout.strip())
        elif name not in UNPRINTED_OUTPUT and step not in LANE_RECORD_WRITES:
            value["out"] = printed_output(name, outcome)
        values[name] = value
    return values


def unique_lines(outcome: Outcome, skip: int) -> list[str]:
    return list(dict.fromkeys(line for line in outcome.stdout.splitlines()[skip:] if line))


def path_values(ran: Ran) -> dict[str, Json]:
    """The paths a conflicting merge-tree or the merges of a fix touch, cut at the printed limit with their full count."""
    values: dict[str, Json] = {}
    if "conflict" in ran and ran["conflict"].returncode:
        conflict = ran["conflict"]
        paths = unique_lines(conflict, 1)
        values["conflict"] = {"code": conflict.returncode, "tree": (conflict.stdout.splitlines() or [""])[0], "paths": [*paths[: SHARED["PRINTED_PATH_LIMIT"]]], "count": len(paths)}
    if "merged" in ran and unique_lines(ran["merged"], 0):
        paths = unique_lines(ran["merged"], 0)
        values["merged"] = {"code": ran["merged"].returncode, "paths": [*paths[: SHARED["PRINTED_PATH_LIMIT"]]], "count": len(paths)}
    return values


def parsed(ran: Ran, name: str) -> Json:
    return json.loads(ran[name].stdout) if name in ran and ran[name].returncode == 0 else None


def answer_headers(outcome: Outcome) -> dict[str, str] | None:
    """The headers of a probe's answer by lower-case name, or None for an answer that says nothing about the quota: no headers, or a failure that is no rate limit refusal."""
    status, *lines = outcome.stdout.splitlines() or [""]
    if not status.startswith("HTTP/") or (outcome.returncode and not RATE_LIMIT_REFUSAL.search(outcome.stderr)):
        return None
    return {name.lower(): value.strip() for name, separator, value in (line.partition(":") for line in lines) if separator}


def named_time(headers: dict[str, str], refused: bool, now: int) -> int | None:
    """The time GitHub's headers name for an exhausted quota, in GitHub's order: retry-after, else the reset of a quota with nothing remaining; None when they name none."""
    emptied = headers.get("x-ratelimit-remaining") == "0"
    if not refused and not emptied:
        return None
    if (after := headers.get("retry-after", "")).isdigit():
        return now + int(after)
    reset = headers.get("x-ratelimit-reset", "")
    return int(reset) if emptied and reset.isdigit() else None


def probed(ran: Ran, now: int, pause: int) -> dict[str, Json] | None:
    """What the readable probes' headers say: each quota's remaining calls, the quotas naming a time still ahead and the time to wait for (the pause from now when none names one), or None when an answer is unreadable and no other names such a time."""
    answers = {name: (headers, ran[name].returncode != 0) for name in RATE_PROBES if (headers := answer_headers(ran[name])) is not None}
    times = {name: found for name, (headers, refused) in answers.items() if (found := named_time(headers, refused, now)) and found > now}
    if not times and len(answers) < len(RATE_PROBES):
        return None
    paused_until = now + pause if pause else 0
    return {
        "quotas": [f"{name} {headers['x-ratelimit-remaining']}" for name, (headers, _refused) in answers.items() if headers.get("x-ratelimit-remaining", "").isdigit()],
        "exhausted": [*sorted(times)],
        "until": max(times.values()) if times else paused_until,
    }


def wait_values(ran: Ran, commands: Commands, until: int, pause: int) -> dict[str, Json]:
    """The time the lane waits for and the seconds slept toward it, which are cut at the printer's own bound; no value when probed reads none."""
    now = int(time.time())
    found: dict[str, Json] | None = {"until": until} if until else probed(ran, now, pause)
    if found is None:
        return {}
    ahead = int_of(found["until"]) - now
    slept = 0
    if ahead <= SHARED["RATE_LIMIT_WAIT_BOUND_SECONDS"] + SHARED["RATE_LIMIT_RESET_SKEW_SECONDS"]:
        slept = max(0, min(ahead, SHARED["RATE_LIMIT_SLEEP_SECONDS"] - int(commands.elapsed())))
    time.sleep(slept)
    return {**found, "now": now, "slept": slept}


@dataclass(frozen=True)
class Check:
    """One check of a pull request's listing, as `gh pr checks` reports it; name and bucket stay as answered, to be printed."""

    name: Json
    bucket: Json
    link: str


def listed_checks(ran: Ran) -> list[Check] | None:
    """The checks of the pull request's listing, or None when it was not read."""
    listing = parsed(ran, "checks")
    if listing is None:
        return None
    return [Check(check["name"], check["bucket"], text_of(check.get("link") or "")) for check in objects_of(listing)]


def precedes(left: Json, right: Json) -> bool:
    """A string sorts among strings and a number among numbers; any other pair raises TypeError."""
    if isinstance(left, str) and isinstance(right, str):
        return left < right
    return number_of(left) < number_of(right)


def key_order(left: Sequence[Json], right: Sequence[Json]) -> int:
    """The order of two sort keys, part by part; equal parts need no order, so keys that differ only later never compare them."""
    for mine, other in zip(left, right, strict=True):
        if mine != other:
            return -1 if precedes(mine, other) else 1
    return 0


def check_order(left: Check, right: Check) -> int:
    """By name, then bucket, so two checks without a name sort by bucket."""
    return key_order((left.name, left.bucket), (right.name, right.bucket))


def printed_keys(values: Mapping[Scalar, Json]) -> dict[str, Json]:
    """The printed line's keys are strings; a name that is none is written as `json.dumps` writes such a key."""
    return {key if isinstance(key, str) else json.dumps(key): value for key, value in values.items()}


def verdict_job_ids(checked: list[Check]) -> list[str]:
    jobs: list[str] = []
    for check in checked:
        found = re.search(r"/job/(\d+)", check.link)
        if check.name == SHARED["VERDICT_CHECK"] and check.bucket == "fail" and found:
            jobs.append(found[1])
    return jobs


def run_verdict_reads(ran: Ran, rest: list[str], commands: Commands) -> None:
    """A red verdict check gets its job's log read; a red verdict beside only a red Sonar check also gets the merge door's dry run."""
    checked = listed_checks(ran) or []
    jobs = verdict_job_ids(checked)
    if not jobs:
        return
    ran["log"] = commands.run("gh", "run", "view", "--job", jobs[0], *target(rest[1]), "--log")
    only_quality_red = all(
        check.name in (SHARED["VERDICT_CHECK"], SHARED["SONAR_CHECK"]) and check.bucket == "fail"
        for check in checked
        if check.bucket not in ("pass", "skipping")
    )
    if only_quality_red:
        ran["door"] = commands.run("quality", "merge", viewed(ran, "baseRepo") + "#" + rest[0], "--head", viewed(ran, "headRefOid"), "--dry-run")


def sorted_checks(ran: Ran) -> list[Check] | None:
    """The checks of the pull request in the order of name and bucket: the order of the listing decides nothing."""
    listing = listed_checks(ran)
    return None if listing is None else sorted(listing, key=cmp_to_key(check_order))


def required_values(ran: Ran, listing: list[Check] | None) -> dict[str, Json] | None:
    """The required checks the pull request's listing does not show as passed, or no value when the rules cannot be read."""
    rules = parsed(ran, "rules")
    if rules is None:
        return None
    buckets = {scalar_of(check.name): check.bucket for check in listing or []}
    contexts = [
        scalar_of(context["context"])
        for rule in objects_of(rules)
        if rule["type"] == "required_status_checks"
        for context in objects_of(object_of(rule["parameters"])["required_status_checks"])
    ]
    unmet = {context: buckets.get(context, "missing") for context in contexts if buckets.get(context, "missing") != "pass"}
    return {"required": printed_keys(unmet)} if unmet else {}


def open_values(listing: list[Check] | None) -> dict[str, Json] | None:
    """The count of the listed checks and those not yet passed or skipped, or no value when the listing cannot be read."""
    if listing is None:
        return None
    return {"count": len(listing), "open": [{"name": check.name, "bucket": check.bucket} for check in listing if check.bucket not in ("pass", "skipping")]}


def check_values(ran: Ran, values: dict[str, Json], listing: list[Check] | None) -> dict[str, Json]:
    """The open and the missing required checks of a pull request's listing."""
    found = (("checks", open_values(listing)), ("rules", required_values(ran, listing)))
    return {name: {**object_of(values[name]), **value} for name, value in found if value is not None}


def failed_on_base(ran: Ran) -> dict[Scalar, dict[str, Json]]:
    """The latest completed run on the base tip of each check that failed, by check name."""
    runs = (check_run for page in objects_of(parsed(ran, "runs") or []) for check_run in objects_of(page["check_runs"]) if check_run["status"] == "completed")
    ordered = sorted(runs, key=cmp_to_key(lambda left, right: key_order((left.get("completed_at") or "", left["id"]), (right.get("completed_at") or "", right["id"]))))
    latest = {scalar_of(check_run["name"]): check_run for check_run in ordered}
    return {name: check_run for name, check_run in latest.items() if check_run["conclusion"] == "failure"}


def log_lines(log: str) -> list[str]:
    """The content lines of a `gh run view --log` text: each line without its `<job>\t<step>\t<timestamp> ` prefix and ANSI colour."""
    return [re.sub(r"^[^\t]*\t[^\t]*\t\S+ ", "", plain(line)) for line in log.splitlines()]


def failed_tests(log: str) -> list[str]:
    """The names of the tests a job log reports as failed: pytest's `FAILED` lines and node's `not ok` and `\u2716` lines."""
    lines = (line.strip() for line in log_lines(log))
    return sorted({trailer.split(found[1], maxsplit=1)[0] for line in lines for pattern, trailer in FAILED_TEST_LINES if (found := pattern.match(line))})


def base_failed_tests(shared: list[Scalar], failed: dict[Scalar, dict[str, Json]], repository: str, commands: Commands) -> dict[str, Json]:
    """Per red shared check, the tests its job on the base tip failed: one log read each, so a branch failing another test shows."""
    reads = {name: commands.run("gh", "run", "view", "--job", str(failed[name]["id"]), *target(repository), "--log") for name in shared}
    return printed_keys({name: [*failed_tests(read.stdout)] for name, read in reads.items() if read.returncode == 0})


def uncovered_paths(ran: Ran) -> str | None:
    """The paths aco check names as outside the claim, as it prints them after `uncovered: `, an empty text when it names none, or None when the read failed or did not run."""
    if "check" not in ran or ran["check"].returncode != 0:
        return None
    lines = (plain(line) for line in ran["check"].stdout.splitlines())
    return next((line.removeprefix("uncovered: ") for line in lines if line.startswith("uncovered: ")), "")


def unclosed_parent(ran: Ran) -> str | None:
    """The parent aco check refuses the pull request for leaving open, an empty text when it accepts it or refuses it for another reason, or None when it gave no answer or did not run."""
    if "check" not in ran:
        return None
    stderr = plain(ran["check"].stderr)
    found = UNCLOSED_PARENT_REFUSAL.search(stderr)
    if found:
        return found[1]
    return "" if ran["check"].returncode == 0 or REFUSAL_LINE.search(stderr) else None


def aco_check_values(step: str, ran: Ran) -> dict[str, Json]:
    """What the open and ci steps read off aco check: the unclosed parent it refuses for, and in ci the paths it names outside the claim."""
    if step == "open":
        return {"unclosed_parent": unclosed_parent(ran)}
    if step == "ci":
        return {"uncovered": uncovered_paths(ran), "unclosed_parent": unclosed_parent(ran)}
    return {}


def pull_values(ran: Ran, values: dict[str, Json], paths: list[str], failed: dict[Scalar, dict[str, Json]]) -> dict[str, Json]:
    listing = sorted_checks(ran)
    found: dict[str, Json] = check_values(ran, values, listing)
    names = {scalar_of(check_run["name"]) for check_run in objects_of(parsed(ran, "headruns") or []) if check_run["status"] != "completed"}
    unfinished = sorted(names, key=cmp_to_key(lambda left, right: key_order((left,), (right,))))
    if unfinished:
        found["headruns"] = {**object_of(values["headruns"]), "open": [*unfinished]}
    view = parsed(ran, "view")
    if view:
        changed = {scalar_of(file["filename"]) for page in array_of(parsed(ran, "changed") or []) for file in objects_of(page)}
        found.update(
            head=object_of(view)["headRefOid"],
            changed_index=[index for index, path in enumerate(paths) if path in changed],
            shared=[check.name for check in listing or [] if check.bucket == "fail" and check.name in failed],
        )
    return found


def stored_verdicts(others: list[dict[str, Json]]) -> list[dict[str, Json]]:
    """The verdicts the earlier runs of the lane stored."""
    return [verdict for stored in others for verdict in objects_of(object_of(stored["record"] or {}).get("verdicts") or [])]


def lost_runs(others: list[dict[str, Json]]) -> bool:
    """Whether an earlier run of the lane stored no record or does not follow its predecessor."""
    return any(stored["record"] is None for stored in others) or not all(stored["follows"] for stored in others)


def stored_runs_view(listing: str, run: str) -> dict[str, Json]:
    """This run's `follows` and what the earlier runs of the lane stored, from `aco lane-record show --json`."""
    try:
        runs = objects_of(json.loads(listing)["runs"])
        own = next(stored for stored in runs if stored["run"] == run)
        others = [stored for stored in runs if stored["run"] != run]
        verdicts = stored_verdicts(others)
        gates = [verdict for verdict in verdicts if verdict["stage"] == "gate"]
        return {
            "follows": own["follows"],
            "approved": [*dict.fromkeys(scalar_of(verdict["sha"]) for verdict in verdicts if verdict["stage"] == "review" and verdict["verdict"] == "approve")],
            "gateRan": any("gate" in collection_of(stored["ran"] or []) for stored in others),
            "lastGate": gates[-1]["verdict"] if gates else None,
            "lost": lost_runs(others),
            "ended": runs[-1]["end_tip"],
            "started": runs[-1]["start_tip"],
        }
    except (ValueError, LookupError, TypeError, AttributeError, StopIteration):
        return {}


def log_values(ran: Ran, values: dict[str, Json]) -> dict[str, Json]:
    """Whether a red verdict names only a pull request's own undeclared loosenings, and whether it accepts only declared ones."""
    lines = log_lines(ran["log"].stdout)
    pull_only = any(line.startswith("! red ") and re.search(r"\d (undeclared loosenings?|declarations? unmatched)\b", line) for line in lines)
    loosenings = any(re.search(r"^! red\b", line) and "only declared loosenings" in line for line in lines)
    return {"log": {**object_of(values["log"]), "pull_only": pull_only, "loosenings": loosenings}}


def folded(text: str) -> str:
    return " ".join(text.split())


def quoted_values(ran: Ran, word: str) -> dict[str, Json]:
    """Whether the item body quotes the word, whitespace runs folded to one space on both sides; only the outcome leaves the printer, never the body."""
    body = folded(ran["item"].stdout)
    return {"quoted": ran["item"].returncode == 0 and any(opening + folded(word) + closing in body for opening, closing in QUOTATION_MARKS)}


def refusal_values(ran: Ran, step: str, nonce: str) -> dict[str, Json]:
    refused = sorted(name for name, outcome in ran.items() if outcome.unreachable)
    limited = sorted(name for name, outcome in ran.items() if outcome.rate_limited)
    found: dict[str, Json] = {"nonce": nonce, "step": step}
    if refused:
        found["unreachable"] = [*refused]
    if limited:
        found["limited"] = [*limited]
    if "brief" in ran:
        brief = object_of(parsed(ran, "brief") or {})
        surfaces = brief.get("touched_surfaces")
        found.update(claimed=brief.get("claim") is not None, surfaces=len(surfaces) if isinstance(surfaces, list) else None)
    return found


def installed_lane() -> dict[str, Json]:
    """The path and build mark of the installed plugin's lane.js, found through the plugin list Claude Code keeps and read only from beneath Claude Code's plugin directory; `err` says why they cannot be read."""
    plugins = os.path.realpath(claude_configuration() / "plugins")
    path = ""
    try:
        listed = json.loads((Path(plugins) / "installed_plugins.json").read_text(encoding="utf-8"))
        path = os.path.realpath(Path(listed["plugins"][INSTALLED_PLUGIN][0]["installPath"]) / INSTALLED_LANE_SCRIPT)
        if not path.startswith(plugins + os.sep):
            raise ValueError(f"the listed install path lies outside {plugins}")
        found = LANE_BUILD_LINE.search(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError, LookupError, TypeError) as unreadable:
        return {"mark": None, "path": path, "err": f"{type(unreadable).__name__}: {unreadable}"}
    if not found:
        return {"mark": None, "path": path, "err": "it holds no LANE_BUILD line"}
    return {"mark": found.group(1), "path": path}


def landing_values(ran: Ran, landing: KeptLanding) -> dict[str, Json]:
    """Whether aco land has ended and merged, the file that keeps its whole output, the lines of it the lane acts on in full, and once merged the day it ended, the head and repository name GitHub holds, the merge commit aco names (else the one GitHub holds) and the sentences of an incomplete follow-up."""
    output = ran["land"].stdout
    merged = landing.finished() and holds_merge(output)
    lines = [line for line in land_lines(output) if line.startswith(RELAYED_LAND_PREFIXES)]
    found: dict[str, Json] = {"finished": landing.finished(), "merged": merged, "output": str(landing.output_file), "lines": [*lines]}
    if merged:
        head, merge_commit, repository = [*(ran["merged_head"].stdout.split() if ran["merged_head"].returncode == 0 else []), "", "", ""][:3]
        found.update(
            date=landing.date(),
            head=head,
            repository=repository,
            merge=next(iter(MERGE_COMMIT.findall("\n".join(lines))), merge_commit),
            incomplete=[line for line in lines if line.startswith(INCOMPLETE_MERGE_PREFIX)],
        )
    return found


def mentioned_numbers(line: str) -> set[str]:
    """Every `#<n>` of a line, casefolded, with the `OWNER/REPO` written right before it."""
    mentions: set[str] = set()
    # The number is optional, so no match fails and backtracks: the line is read once.
    for path, number in re.findall(r"([\w./-]*)(#\d+)?", line):
        if number:
            *_, owner, repository = ["", "", *path.split("/")]
            mentions.add((f"{owner}/{repository}{number}" if owner and repository else number).casefold())
    return mentions


def aftermath_values(ran: Ran, name: str, foreign_name: str) -> dict[str, Json]:
    """The item's parent and state, whether that parent sits in another repository, and whether its next line names the item as its repository does."""
    shown = object_of(parsed(ran, "item") or {})
    parent = parent_of(ran)
    # A parent in this repository may name the item bare or with this repository, whose name GitHub reads without regard to case.
    names = (foreign_name,) if is_foreign(parent or "") else (name, foreign_name)
    next_line = text_of(object_of(parsed(ran, "parentbody") or {}).get("next") or "") if parent else ""
    mentions = mentioned_numbers(next_line)
    still_named = any(known.casefold() in mentions for known in names if known)
    return {"parent": parent, "foreign": is_foreign(parent or ""), "state": shown.get("state"), "parent_next": still_named}


def finishing_values(step: str, ran: Ran, rest: list[str]) -> dict[str, Json]:
    """The values only the landing steps print."""
    if step == "checkout":
        return {"kept": KeptLanding.of(*rest[:3]).checkout()}
    if step == "land":
        return {"landing": landing_values(ran, KeptLanding.of(*rest[:3]))}
    return aftermath_values(ran, rest[1], rest[3]) if step == "aftermath" else {}


def printed_values(step: str, rest: list[str], word: str | None, nonce: str, commands: Commands) -> dict[str, Json]:
    ran = run_step_commands(step, rest, commands)
    run_verdict_reads(ran, rest, commands)
    # A probe's error text is GitHub's own, so the wait step prints none of its commands' answers.
    values: dict[str, Json] = wait_values(ran, commands, *map(int, rest)) if step == "wait" else command_values(step, ran)
    values.update(path_values(ran))
    if step == "open":
        values["number"] = number(ran)
    if step == "branch":
        values["number"] = next((pull["number"] for pull in opened(ran)), None)
    if step in RUN_STEPS:
        values["installed"] = installed_lane()
    values.update(aco_check_values(step, ran))
    values.update(finishing_values(step, ran, rest))
    failed = failed_on_base(ran)
    values.update(pull_values(ran, values, decoded_paths(rest[2]) if step == "ci" else [], failed))
    if step == "ci" and (shared := values.get("shared")):
        values["base_failed"] = base_failed_tests([*map(scalar_of, array_of(shared))], failed, rest[1], commands)
    if "lane" in ran and ran["lane"].returncode == 0:
        values["lane"] = {**object_of(values["lane"]), **stored_runs_view(ran["lane"].stdout, rest[1])}
    if "log" in ran:
        values.update(log_values(ran, values))
    values.update(refusal_values(ran, step, nonce))
    if word is not None and "item" in ran:
        values.update(quoted_values(ran, word))
    return values


# --- the printed line ---


def cut_errors(values: dict[str, Json]) -> dict[str, Json]:
    """Cuts each failed command's error text to its share of the line's budget, keeping its front (the refusals of aco and GitHub put the reason first)."""
    errored = {name: value for name, value in values.items() if isinstance(value, dict) and value.get("err")}
    room = SHARED["ERROR_LINE_BUDGET"] // max(1, len(errored))
    marker = SHARED["ERROR_CUT_MARKER"]
    cut = {name: {**value, "err": error[: room - len(marker)] + marker} for name, value in errored.items() if len(error := text_of(value["err"])) > room}
    return {**values, **cut}


def same_value(left: Json, right: Json) -> bool:
    """Equal as JSON texts, so 0 is not False and 1 is not True; objects equal key by key."""
    if isinstance(left, dict) and isinstance(right, dict):
        return len(left) == len(right) and all(key in right and same_value(value, right[key]) for key, value in left.items())
    return json.dumps(left) == json.dumps(right)


def without_defaults(values: dict[str, Json], defaults: dict[str, Json]) -> dict[str, Json]:
    """The values with every entry that equals its declared default left off; an entry that has defaults of its own is cut key by key."""
    return {
        key: without_defaults(value, default) if isinstance(value, dict) and isinstance(default := defaults.get(key), dict) else value
        for key, value in values.items()
        if not (key in defaults and same_value(defaults[key], value))
    }


def relay_line(values: dict[str, Json]) -> str:
    payload = json.dumps(values, ensure_ascii=True, separators=(",", ":"), sort_keys=True)
    return f'{{"crc":"{zlib.crc32(payload.encode()):08x}","v":{payload}}}'


def crc_of(arguments: list[str]) -> str:
    return f"{zlib.crc32(chr(0).join(arguments).encode()):08x}"


def existing_directory(path: str) -> str:
    """The real path of a directory that exists; the printer ends before a command runs when the lane named none."""
    resolved = os.path.realpath(path)
    if not os.path.isdir(resolved):
        sys.exit(f"the worktree is not a directory: {path}")
    return resolved


def main(arguments: list[str]) -> None:
    worktree, step, *rest, nonce, crc = arguments
    if crc != crc_of(arguments[:-1]):
        sys.exit("the arguments are not those the lane built")
    if step in SILENT_STEPS:
        SILENT_STEPS[step](*rest)
        return
    if step not in STEP_COMMANDS:
        sys.exit(f"no such step: {step}")
    # A branch step's quoted word is only searched for in the item body and reaches no command.
    word = urllib.parse.unquote(rest[2]) if step == "branch" else None
    command_arguments = [command_argument(argument) for argument in (rest[:3] if step == "branch" else rest)]
    values = cut_errors(printed_values(step, command_arguments, word, nonce, Commands(existing_directory(worktree), worktree)))
    print(relay_line(without_defaults(values, SHARED["defaults"][step])))


if __name__ == "__main__":
    main(sys.argv[1:])
