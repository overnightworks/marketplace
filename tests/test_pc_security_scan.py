from __future__ import annotations

import json
import os
import pwd
import re
import shutil
import stat
import time
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from types import ModuleType
from typing import TYPE_CHECKING

import pytest
from json_value import Json, JsonObject, json_collection, json_object, json_text

from hook_fixtures import hanging_tool_with_a_child, install_fake, start_returns_once_recorded, wait_until_gone
from quality_fixtures import FAKE_KEY, HomeScene
from script_under_test import REPOSITORY_ROOT, load_script

if TYPE_CHECKING:
    from system_facts import Fact


SKILLS = REPOSITORY_ROOT / "plugins" / "atelier" / "skills"
scan_home = load_script("scan_home", SKILLS / "pc-security" / "scripts")
tidy_home = load_script("tidy_home", SKILLS / "pc-tidy" / "scripts")

PEM_BODY_LINE = "MIIEowIBAAKCAQEA7bq3" + "x" * 44
HOSTILE_NAME = "k\x1b\u202e.txt"
SEGMENT_LENGTH = 8
SPARSE_MEGABYTES = 40
# What a refusal of the kept files may say: fixed words, digits and rule, section or field names, never a value.
REFUSED_AT = r"(?:hit at line \d+ in (?:section|field) [a-z0-9-]+ by rule [a-z0-9-]+|hit by rule [a-z0-9-]+|unchecked: [a-z0-9-]+)"
REFUSED_FILE = rf"(?:{re.escape(scan_home.PAGE_FILE)}|{re.escape(scan_home.STATE_FILE)}) \({REFUSED_AT}(?:, {REFUSED_AT})*\)"
REFUSAL = re.compile(rf"error: the self-check refused {REFUSED_FILE}(?:, {REFUSED_FILE})*; [a-z ,]+\n")

def pem_key() -> str:
    return "-----BEGIN " + "RSA PRIVATE KEY-----\n" + (PEM_BODY_LINE + "\n") * 6 + "-----END " + "RSA PRIVATE KEY-----\n"


def segments(value: str) -> set[str]:
    return {value[start:start + SEGMENT_LENGTH] for start in range(len(value) - SEGMENT_LENGTH + 1)}


class Scene(HomeScene):
    """A temporary home and state directory, a stand-in quality on PATH, an injected clock and the script's output."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
        super().__init__(root, monkeypatch, capsys)
        self.clock_offset = scan_home.MARK_SLACK_SECONDS  # the mark is then the real moment the run starts
        self.facts: tuple[Fact, ...] = ()

    def run(self, *arguments: str, state: Path | None = None) -> int:
        self.log.write_text("")
        self.capsys.readouterr()  # the streams then hold only this run's output
        code = scan_home.main(["--home", str(self.home), "--state", str(state or self.state), *arguments],
                              clock=lambda: time.time() + self.clock_offset, collect_facts=self.collected_facts)
        return code

    def collected_facts(self, home: Path) -> tuple[Fact, ...]:
        return self.facts

    def calls(self) -> list[JsonObject]:
        return [json_object(json.loads(line)) for line in self.log.read_text().splitlines()]

    def batches(self) -> list[list[str]]:
        """The names handed to each call of the last run."""
        return [[json_text(name) for name in json_collection(call["names"])] for call in self.calls()]

    def handed(self) -> list[str]:
        """The home-relative names of the files handed over in the last run, in order, the page and state left out."""
        return [Path(name).relative_to(self.home).as_posix()
                for batch in self.batches() for name in batch if Path(name).is_relative_to(self.home)]

    @property
    def page(self) -> str:
        return (self.state / scan_home.PAGE_FILE).read_text()

    def written(self) -> str:
        return "".join(path.read_text(errors="replace") for path in self.state.rglob("*") if path.is_file())

    def kept(self) -> tuple[str, str]:
        return self.page, (self.state / scan_home.STATE_FILE).read_text()

    def refusal(self) -> str:
        """The one line a refused keep prints on stderr, held to the words a refusal may use."""
        captured = self.capsys.readouterr()
        assert (captured.out, bool(REFUSAL.fullmatch(captured.err))) == ("", True), captured.err
        return captured.err


@pytest.fixture
def scene(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Scene:
    scene = Scene(tmp_path, monkeypatch, capsys)
    scene.install_fake()
    return scene


def assert_value_free(value: str, *texts: str) -> None:
    leaked = [segment for segment in segments(value) for text in texts if segment in text]
    assert leaked == []


@pytest.mark.parametrize(
    ("relative", "text", "value", "row"),
    [
        ("notes/config.txt", f"first\nsecond\ntoken = {FAKE_KEY}\n", FAKE_KEY, "~/notes/config.txt  aws-access-token ×1 (line 3)"),
        ("notes/id.pem", "header\n" + pem_key(), PEM_BODY_LINE, "~/notes/id.pem  private-key ×1 (line 2)"),
    ],
    ids=["one-line key", "multi-line private key"],
)
def test_a_planted_key_is_reported_as_file_line_and_rule_and_no_value_is_written(
    scene: Scene, relative: str, text: str, value: str, row: str,
):
    scene.plant(relative, text)
    code = scene.run()
    streams = scene.streams()
    assert (code, row in scene.page) == (1, True)
    assert_value_free(value, streams, scene.written())
    assert not (scene.state / scan_home.SCRATCH_DIRECTORY).exists()


def test_a_finding_quality_gives_no_line_for_is_shown_with_its_rule_and_count_only(scene: Scene):
    scene.plant("lineless.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    assert "- ~/lineless.txt  aws-access-token ×1" in scene.page.splitlines()


def test_a_run_on_a_github_runner_is_judged_like_any_other(scene: Scene, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    assert "~/notes/config.txt  aws-access-token ×1 (line 1)" in scene.page


@pytest.mark.parametrize(
    "mode", ["interrupt", "interrupt-as-it-finishes"], ids=["while-quality-runs", "as-quality-finishes"]
)
def test_an_interrupted_scan_says_so_in_one_line_keeps_the_earlier_state_and_empties_the_scratch(scene: Scene, mode: str):
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    scene.run()
    kept = (scene.page, (scene.state / scan_home.STATE_FILE).read_text())

    scene.monkeypatch.setenv("FAKE_MODE", mode)
    assert scene.run("--full") == 130
    streams = scene.streams()
    assert "interrupted" in streams
    assert "Traceback" not in streams
    assert kept == (scene.page, (scene.state / scan_home.STATE_FILE).read_text())
    assert not (scene.state / scan_home.SCRATCH_DIRECTORY).exists()


@pytest.mark.parametrize(
    "mode",
    ["garbage", "invalid-utf8", "exit-three", "interrupted", "empty-failure", "silent-clean", "clean-with-row",
     "finding-without-closing", "stranger", "miscount-clean", "miscount-findings"],
)
def test_a_hostile_scanner_makes_the_script_fail_keep_no_state_and_quote_nothing(scene: Scene, monkeypatch: pytest.MonkeyPatch, mode: str):
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    monkeypatch.setenv("FAKE_MODE", mode)
    code = scene.run()
    streams = scene.streams()
    assert code == 2
    assert not (scene.state / scan_home.PAGE_FILE).exists()
    assert not (scene.state / scan_home.STATE_FILE).exists()
    assert_value_free(FAKE_KEY, streams, scene.written())
    assert "surprise" not in streams


def test_a_hostile_scanner_leaves_the_earlier_page_and_state_as_they_were(scene: Scene, monkeypatch: pytest.MonkeyPatch):
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    scene.run()
    kept = (scene.page, (scene.state / scan_home.STATE_FILE).read_text())
    monkeypatch.setenv("FAKE_MODE", "garbage")
    assert scene.run("--full") == 2
    assert kept == (scene.page, (scene.state / scan_home.STATE_FILE).read_text())


@pytest.mark.parametrize(
    ("main", "scanner"),
    [(scan_home.main, scan_home), (tidy_home.main, tidy_home.scan_home)],
    ids=["pc-security scan", "pc-tidy list"],
)
def test_a_scanner_that_does_not_finish_a_batch_in_time_fails_the_run(
    scene: Scene, monkeypatch: pytest.MonkeyPatch, main: Callable[[list[str]], int], scanner: ModuleType,
):
    scene.plant("README.md", "| Ordner | Inhalt |\n|---|---|\n| `notes` | writing |\n")
    scene.plant("stray.txt")
    monkeypatch.setenv("FAKE_MODE", "hang")
    monkeypatch.setattr(scanner, "BATCH_TIMEOUT_SECONDS", 0.5)
    assert main(["--home", str(scene.home), "--state", str(scene.state)]) == 2
    assert "in time" in scene.streams()
    assert not (scene.state / scan_home.SCRATCH_DIRECTORY).exists()


def test_quality_out_of_time_leaves_no_process_it_started_behind(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, child_marker: Path):
    bin_directory, scratch = tmp_path / "bin", tmp_path / "scratch"
    bin_directory.mkdir()
    scratch.mkdir()
    install_fake(bin_directory, scan_home.QUALITY, hanging_tool_with_a_child(child_marker))
    monkeypatch.setenv("PATH", f"{bin_directory}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setattr(scan_home, "BATCH_TIMEOUT_SECONDS", 0.5)
    start_returns_once_recorded(monkeypatch, child_marker)
    with pytest.raises(scan_home.ScanFailed, match="did not finish a batch in time"):
        scan_home.ask_quality(scan_home.HANDED_FILES, b"a.txt\0", scratch)
    wait_until_gone(int(child_marker.read_text()))


@pytest.mark.parametrize("problem", ["missing", "not startable", "old"])
def test_a_missing_or_older_quality_exits_two_naming_the_upgrade_and_writes_no_state(
    scene: Scene, monkeypatch: pytest.MonkeyPatch, problem: str,
):
    if problem == "missing":
        monkeypatch.setenv("PATH", str(scene.root))
    elif problem == "not startable":
        monkeypatch.setenv("PATH", str(scene.bin))
        (scene.bin / "quality").chmod(0o644)
    else:
        monkeypatch.setenv("FAKE_MODE", "old")
    assert scene.run() == 2
    assert "v0.30.0 or newer" in scene.streams()
    assert not scene.state.exists()


@pytest.mark.parametrize(
    "store",
    [".ssh/id_ed25519", ".gnupg/private-keys/key", ".config/gh/hosts.yml", ".docker/config.json", ".kube/config",
     ".config/sops/age/keys.txt", ".claude/.credentials.json", ".codex/auth.json", ".pki/nssdb/key4.db",
     ".config/mozilla/firefox/abc.default/logins.json", ".config/Code/Cookies", "snap/some-browser/profile/Login Data"],
)
def test_a_store_planted_readable_is_never_handed_over_and_is_listed_by_name_mode_owner_and_date(scene: Scene, store: str):
    path = scene.plant(store, f"token = {FAKE_KEY}\n")
    path.chmod(0o640)
    assert scene.run() == 0
    assert scene.handed() == []
    listed = [line for line in scene.page.splitlines() if line.startswith("- ~/") and "  mode " in line]
    assert len(listed) == 1
    assert re.search(r"  mode [0-7]{3,4}  ", listed[0])
    assert pwd.getpwuid(os.getuid()).pw_name in listed[0]
    assert datetime.fromtimestamp(path.stat().st_mtime, UTC).strftime("%Y-%m-%d") in listed[0]


def test_a_directory_store_is_one_line_however_many_files_it_holds(scene: Scene):
    for number in range(3):
        scene.plant(f".ssh/key{number}")
    scene.run()
    assert len([line for line in scene.page.splitlines() if "~/.ssh" in line]) == 1


def test_directories_links_big_and_special_files_are_left_unopened_and_counted_by_reason(scene: Scene):
    scene.plant(".cache/pip/key.txt", FAKE_KEY)
    scene.plant("project/node_modules/lib/key.txt", FAKE_KEY)
    scene.plant("project/.git/config", FAKE_KEY)
    scene.plant("link-target.txt")
    (scene.home / "link").symlink_to(scene.home / "link-target.txt")
    os.mkfifo(scene.home / "pipe")
    with (scene.home / "huge.bin").open("wb") as huge:
        huge.truncate(scan_home.FILE_BYTES_CAP + 1)
    assert scene.run() == 0
    assert scene.handed() == ["link-target.txt"]
    assert {
        "- directories not opened: cache or toolchain: 1",
        "- directories not opened: dependencies: 1",
        "- directories not opened: git history: 1",
        "- links, never followed: 1",
        "- not regular files: 1",
        "- files larger than 64 MiB: 1",
        "- binary files and archives are not looked into",
    } <= set(scene.page.splitlines())


def test_only_changed_files_are_handed_over_and_a_new_status_change_time_counts(scene: Scene):
    for name in ("a.txt", "b.txt", "c.txt"):
        scene.plant(name)
    assert scene.run() == 0
    assert sorted(scene.handed()) == ["a.txt", "b.txt", "c.txt"]
    scene.plant("a.txt", "changed\n")
    os.utime(scene.home / "b.txt", (1_000_000, 1_000_000))  # an old mtime, a new ctime
    assert scene.run() == 0
    assert sorted(scene.handed()) == ["a.txt", "b.txt"]
    assert "- scan: changed files since " in scene.page


def test_a_finding_stands_at_the_new_path_after_a_parent_rename_and_leaves_when_its_file_is_clean_or_gone(scene: Scene):
    scene.plant("old/config.txt", f"token = {FAKE_KEY}\n")
    scene.plant("keep/other.txt", f"token = {FAKE_KEY}\n")
    scene.plant("gone/third.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    (scene.home / "old").rename(scene.home / "new")
    (scene.home / "gone" / "third.txt").unlink()
    assert scene.run() == 1
    assert scene.handed() == []
    assert "~/new/config.txt  aws-access-token ×1 (line 1)" in scene.page
    assert "~/old" not in scene.page
    assert "third.txt" not in scene.page
    scene.plant("new/config.txt", "clean now\n")
    scene.run()
    assert "~/new/config.txt" not in scene.page
    assert "~/keep/other.txt  aws-access-token ×1 (line 1)" in scene.page


@pytest.mark.parametrize(
    ("destination", "row"),
    [
        (".cache/deep/moved", "~/.cache/deep/moved/key.txt  aws-access-token ×1 (line 1)"),
        ("node_modules/moved", "~/node_modules/moved/key.txt  aws-access-token ×1 (line 1)"),
        (None, "~/work/key.txt  aws-access-token ×1 (line 1)"),
    ],
    ids=["pruned cache", "pruned dependencies", "directory that became a profile"],
)
def test_a_finding_stands_when_its_file_moves_where_the_walk_does_not_open_or_its_directory_stops_being_opened(
    scene: Scene, destination: str | None, row: str,
):
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    if destination is None:
        scene.plant("work/Cookies")
    else:
        scene.plant(f"{destination}/other.txt")
        (scene.home / "work" / "key.txt").rename(scene.home / destination / "key.txt")
    assert scene.run() == 1
    assert row in scene.page
    assert scene.handed() == []


@pytest.mark.parametrize(
    "destination",
    [".ssh", "profile", ".cache/app/profile"],
    ids=["key store", "browser profile", "profile inside a pruned tree"],
)
def test_a_finding_leaves_when_its_file_moves_into_a_store_the_walk_never_opens(scene: Scene, destination: str):
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    scene.plant(f"{destination}/other.txt")
    scene.plant(f"{destination}/Cookies")
    (scene.home / "work" / "key.txt").rename(scene.home / destination / "key.txt")
    assert scene.run() == 0
    assert "key.txt" not in scene.page
    assert scene.handed() == []


def test_a_finding_leaves_when_another_file_takes_its_path_and_the_scan_finds_it_clean(scene: Scene):
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    (scene.home / "work" / "saved.txt").write_text("clean now\n")
    (scene.home / "work" / "saved.txt").replace(scene.home / "work" / "key.txt")
    assert scene.run() == 0
    assert "key.txt" not in scene.page


def test_a_finding_leaves_when_its_file_is_gone_although_directories_stay_unopened(scene: Scene):
    scene.plant(".cache/other.txt")
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    (scene.home / "work" / "key.txt").unlink()
    assert scene.run() == 0
    assert "key.txt" not in scene.page


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every directory")
@pytest.mark.parametrize(
    ("mode", "counted"), [(0, "directories not readable"), (0o600, "entries not readable")],
    ids=["no access", "listable but not enterable"],
)
def test_a_finding_leaves_when_the_locating_pass_meets_an_unreadable_directory_under_a_pruned_one(scene: Scene, mode: int, counted: str):
    scene.plant(".cache/locked/other.txt")
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    (scene.home / "work" / "key.txt").unlink()
    (scene.home / ".cache" / "locked").chmod(mode)
    try:
        assert scene.run() == 0
        assert f"- {counted}: 1" in scene.page
        assert "key.txt" not in scene.page
    finally:
        (scene.home / ".cache" / "locked").chmod(0o700)


def test_a_file_the_scanner_could_not_read_is_counted_and_handed_again_on_the_next_run(scene: Scene):
    scene.plant("vanishing.txt")
    scene.plant("kept.txt")
    assert scene.run() == 0
    assert "- files quality could not read: 1" in scene.page
    assert scene.run() == 0
    assert scene.handed() == ["vanishing.txt"]


@pytest.mark.parametrize(
    "files",
    [
        pytest.param([("big1.bin", SPARSE_MEGABYTES * 2**20), ("big2.bin", SPARSE_MEGABYTES * 2**20)], id="bytes"),
        pytest.param([(f"small{number}.txt", 0) for number in range(scan_home.BATCH_BYTES // scan_home.BLOCK_BYTES + 1)],
                     id="copies"),
    ],
)
def test_the_scan_runs_in_batches_bounded_by_the_size_of_the_copies(scene: Scene, files: list[tuple[str, int]]):
    for name, size in files:
        with (scene.home / name).open("wb") as handle:
            handle.truncate(size)
    assert scene.run() == 0
    batches = [batch for batch in scene.batches() if batch and Path(batch[0]).is_relative_to(scene.home)]
    assert [len(batch) for batch in batches] == [len(files) - 1, 1]


def test_quality_runs_with_its_scratch_in_a_private_directory_the_script_empties_at_its_start(scene: Scene):
    scene.plant("a.txt")
    stale = scene.state / scan_home.SCRATCH_DIRECTORY / "stale-copy"
    stale.parent.mkdir(parents=True)
    stale.write_text("left by a killed run")
    scene.run()
    scratch = scene.state / scan_home.SCRATCH_DIRECTORY
    batch = next(call for call in scene.calls() if call["names"])
    assert (batch["tmpdir"], batch["cwd"], batch["scratch"]) == (str(scratch), str(scratch), [])
    assert stat.S_IMODE(scene.state.stat().st_mode) == 0o700
    assert stat.S_IMODE((scene.state / scan_home.PAGE_FILE).stat().st_mode) == 0o600


def test_a_page_refused_for_a_key_in_a_fact_line_names_its_section_and_the_kept_state_makes_the_next_run_short(scene: Scene):
    scene.plant("a.txt")
    assert scene.run() == 0
    earlier_page = scene.page
    scene.plant("b.txt")
    scene.facts = (scan_home.Fact("Listening ports", (f"tcp {FAKE_KEY}",)),)
    assert scene.run() == 2
    refusal = scene.refusal()
    assert re.search(r"refused page\.md \(hit at line \d+ in section listening-ports by rule aws-access-token\); "
                     r"the state was kept, the earlier page was not replaced\n", refusal)
    assert scene.page == earlier_page
    assert_value_free(FAKE_KEY, refusal, scene.written())
    scene.facts = ()
    scene.plant("c.txt")
    assert scene.run() == 0
    assert scene.handed() == ["c.txt"]


def test_a_file_named_with_a_key_refuses_page_and_state_by_section_and_field_and_keeps_nothing(scene: Scene):
    scene.plant("a.txt")
    assert scene.run() == 0
    earlier = scene.kept()
    scene.plant(f"{FAKE_KEY}.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 2
    refusal = scene.refusal()
    assert re.search(r"page\.md \(.*hit at line \d+ in section findings by rule aws-access-token.*\), state", refusal)
    assert re.search(r"state\.json \(hit at line \d+ in field path by rule aws-access-token\)", refusal)
    assert refusal.endswith("; nothing was kept, the next run repeats the scan\n")
    assert scene.kept() == earlier
    assert_value_free(FAKE_KEY, refusal, scene.written())


@pytest.mark.parametrize(
    ("unchecked", "outcome", "handed_next"),
    [
        (scan_home.PAGE_FILE, "the state was kept, the earlier page was not replaced", ["c.txt"]),
        (scan_home.STATE_FILE, "nothing was kept, the next run repeats the scan", ["b.txt", "c.txt"]),
    ],
    ids=["an unchecked page keeps the state", "an unchecked state keeps nothing"],
)
def test_a_kept_file_quality_could_not_check_is_named_unchecked_and_the_earlier_page_stays(
    scene: Scene, monkeypatch: pytest.MonkeyPatch, unchecked: str, outcome: str, handed_next: list[str],
):
    scene.plant("a.txt")
    assert scene.run() == 0
    earlier_page = scene.page
    scene.plant("b.txt", f"token = {FAKE_KEY}\n")
    monkeypatch.setenv("FAKE_MODE", f"unchecked:{unchecked}")
    assert scene.run() == 2
    refusal = scene.refusal()
    assert refusal.endswith(f"refused {unchecked} (unchecked: gone); {outcome}\n")
    assert scene.page == earlier_page
    assert_value_free(FAKE_KEY, refusal, scene.written())
    monkeypatch.delenv("FAKE_MODE")
    scene.plant("c.txt")
    assert scene.run() == 1
    assert sorted(scene.handed()) == handed_next


@pytest.mark.parametrize(
    ("reason", "name"),
    [
        ("larger than 64 MiB", "larger-than-64-mib"),
        ("cannot be copied · ENOSPC", "cannot-be-copied-enospc"),
        ("a link, never followed", "a-link-never-followed"),
    ],
    ids=["too large", "an errno", "a link"],
)
def test_the_refusal_names_the_reason_quality_gave_for_an_unchecked_file_as_a_name(
    scene: Scene, monkeypatch: pytest.MonkeyPatch, reason: str, name: str,
):
    scene.plant("a.txt")
    monkeypatch.setenv("FAKE_MODE", f"unchecked:{scan_home.PAGE_FILE}")
    monkeypatch.setenv("FAKE_REASON", reason)
    assert scene.run() == 2
    assert f"refused page.md (unchecked: {name}); " in scene.refusal()


def test_the_state_directory_inside_the_home_is_not_scanned(scene: Scene):
    scene.plant("a.txt")
    inside = scene.home / ".local" / "state" / "pc-security"
    assert scene.run(state=inside) == 0
    assert scene.run(state=inside) == 0
    assert [name for name in scene.handed() if not name.startswith(f".local/state/pc-security/{scan_home.SCRATCH_DIRECTORY}/")] == []
    assert "- directories not opened: this script's own state: 1" in (inside / scan_home.PAGE_FILE).read_text()


@pytest.mark.parametrize(
    ("reason", "arguments", "advance"),
    [("requested", ["--full"], 0), ("quality changed since the last full scan", [], 0),
     ("the last full scan is over 30 days old", [], scan_home.FULL_SCAN_AGE_SECONDS + 1)],
)
def test_a_full_scan_runs_on_request_after_quality_changed_and_when_the_last_one_is_old(
    scene: Scene, monkeypatch: pytest.MonkeyPatch, reason: str, arguments: list[str], advance: int
):
    scene.plant("a.txt")
    assert scene.run() == 0
    assert "no earlier full scan" in scene.streams()
    assert scene.run() == 0
    assert "scan: changed files since" in scene.streams()
    scene.clock_offset += advance
    if reason.startswith("quality"):
        monkeypatch.setenv("FAKE_VERSION", "0.31.0")
    assert scene.run(*arguments) == 0
    assert f"scan: full ({reason})" in scene.streams()
    assert scene.handed() == ["a.txt"]


def state_text(finding: JsonObject | None = None, **fields: Json) -> str:
    """A state file of the script's form with one finding, the named fields of the record or of its finding replaced."""
    entry: JsonObject = {"path": "gone.txt", "device": 1, "inode": 1, "rules": [["a-rule", 1, [1]]]}
    record: JsonObject = {
        "version": scan_home.STATE_VERSION, "scanner": "0.30.0", "last_full": 1.0, "mark": 0,
        "found": [entry | (finding or {})], "unread": [[1, 1]],
    }
    return json.dumps(record | fields)


@pytest.mark.parametrize(
    "damage",
    [
        pytest.param("not json", id="unreadable"),
        pytest.param(state_text(version=99), id="other version"),
        pytest.param(state_text(version=True), id="a version that is a boolean"),
        pytest.param(state_text(scanner=30), id="a scanner that is a number"),
        pytest.param(state_text(last_full=None), id="no time of the last full scan"),
        pytest.param(state_text(mark=None), id="no mark"),
        pytest.param(state_text(found={}), id="findings that are no list"),
        pytest.param(state_text(unread=""), id="unread files that are no list"),
        pytest.param(state_text(unread=[["a device", 1]]), id="an unread device that is text"),
        pytest.param(state_text({"path": 1}), id="a path that is a number"),
        pytest.param(state_text({"device": "a device"}), id="a device that is text"),
        pytest.param(state_text({"inode": 1.5}), id="an inode that is a fraction"),
        pytest.param(state_text({"rules": [[1, 1, [1]]]}), id="a rule that is a number"),
        pytest.param(state_text({"rules": [["a-rule", "many", [1]]]}), id="a hit count that is text"),
        pytest.param(state_text({"rules": [["a-rule", 1, {}]]}), id="line numbers that are no list"),
        pytest.param(state_text({"rules": [["a-rule", 1, ["1"]]]}), id="a line number that is text"),
    ],
)
def test_a_state_file_that_is_not_this_scripts_stops_the_run_and_is_left_alone(scene: Scene, damage: str):
    scene.state.mkdir()
    (scene.state / scan_home.STATE_FILE).write_text(damage)
    assert scene.run("--full") == 2
    assert "remove it to start over" in scene.streams()
    assert (scene.state / scan_home.STATE_FILE).read_text() == damage


@pytest.mark.parametrize(
    ("text", "row", "hits"),
    [
        ("header\n" + f"token = {FAKE_KEY}\n" * 812, "aws-access-token ×812 (lines 2, 3, 4, ...)", 812),
        (f"{FAKE_KEY} {FAKE_KEY} {FAKE_KEY}\n\n\n\n{FAKE_KEY}\n\n\n\n{FAKE_KEY}\n",
         "aws-access-token ×5 (lines 1, 5, 9, ...)", 5),
        (" ".join([FAKE_KEY] * 5) + "\n", "aws-access-token ×5 (line 1)", 5),
    ],
    ids=["a hit on each of many lines", "several hits on the first of three lines", "every hit on one line"],
)
def test_many_hits_in_one_file_are_one_finding_with_their_count_and_first_three_line_numbers(scene: Scene, text: str, row: str, hits: int):
    scene.plant("notes/keys.txt", text)
    assert scene.run() == 1
    assert [line for line in scene.page.splitlines() if line.startswith("- ~/notes/")] == [f"- ~/notes/keys.txt  {row}"]
    assert f"- ~/notes  1 file, {hits} hits" in scene.page
    assert "findings standing: 1;" in scene.streams()
    kept = scene.page
    assert scene.run() == 1
    assert scene.handed() == []
    assert kept.split("## Places", 1)[1] == scene.page.split("## Places", 1)[1]


def test_a_place_shows_twenty_files_most_rules_first_counts_the_rest_and_shows_them_once_the_earlier_ones_are_fixed(scene: Scene):
    for number in range(22):
        scene.plant(f"notes/key{number:02}.txt", f"token = {FAKE_KEY}\n")
    scene.plant("notes/zz.txt", f"token = {FAKE_KEY}\n" + pem_key())
    scene.plant("loose.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1

    def part() -> list[str]:
        return scene.page.split("### ~/notes\n", 1)[1].split("\n## ", 1)[0].split("\n### ", 1)[0].strip().splitlines()

    assert part() == [
        "- ~/notes/zz.txt  aws-access-token ×1 (line 1); private-key ×1 (line 2)",
        *(f"- ~/notes/key{number:02}.txt  aws-access-token ×1 (line 1)" for number in range(19)),
        "- 3 more files stand here",
    ]
    assert "- ~/loose.txt  1 file, 1 hit\n- ~/notes  23 files, 24 hits\n" in scene.page
    assert "### ~/loose.txt\n\n- ~/loose.txt  aws-access-token ×1 (line 1)\n" in scene.page
    for number in range(3):
        (scene.home / "notes" / f"key{number:02}.txt").unlink()
    assert scene.run() == 1
    assert scene.handed() == []
    assert part()[-3:] == [f"- ~/notes/key{number:02}.txt  aws-access-token ×1 (line 1)" for number in range(19, 22)]


def test_a_state_of_version_1_is_read_as_no_earlier_scan(scene: Scene):
    scene.plant("a.txt", f"token = {FAKE_KEY}\n")
    scene.state.mkdir()
    (scene.state / scan_home.STATE_FILE).write_text(json.dumps(
        {"version": 1, "scanner": "0.30.0", "last_full": time.time(), "mark": time.time_ns() * 2, "found": [], "unread": []}
    ))
    assert scene.run() == 1
    assert "scan: full (no earlier full scan)" in scene.streams()
    assert scene.handed() == ["a.txt"]


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every directory")
@pytest.mark.parametrize(
    ("mode", "counted"), [(0, "directories not readable"), (0o600, "entries not readable")],
    ids=["no access", "listable but not enterable"],
)
def test_an_unreadable_directory_is_counted_and_keeps_the_findings_below_it(scene: Scene, mode: int, counted: str):
    scene.plant("locked/config.txt", f"token = {FAKE_KEY}\n")
    scene.run()
    (scene.home / "locked").chmod(mode)
    try:
        assert scene.run() == 1
        assert f"- {counted}: 1" in scene.page
        assert "~/locked/config.txt  aws-access-token ×1 (line 1)" in scene.page
    finally:
        (scene.home / "locked").chmod(0o700)


def test_a_missing_home_exits_two_and_leaves_the_earlier_page(scene: Scene):
    scene.plant("a.txt")
    scene.run()
    kept = scene.page
    scene.home.rename(scene.root / "moved")
    assert scene.run() == 2
    assert "error: " in scene.streams()
    assert scene.page == kept


@pytest.mark.parametrize("foreign", ["scratch/mine.txt", "notes.txt"], ids=["a scratch of the operator's", "a stray file"])
def test_a_state_directory_holding_anything_not_the_scripts_is_refused_and_left_untouched(scene: Scene, foreign: str):
    kept = scene.state / foreign
    kept.parent.mkdir(parents=True)
    kept.write_text("mine")
    scene.state.chmod(0o755)
    assert scene.run() == 2
    assert "are not this script's" in scene.streams()
    assert kept.read_text() == "mine"
    assert stat.S_IMODE(scene.state.stat().st_mode) == 0o755
    assert not (scene.state / scan_home.PAGE_FILE).exists()


def test_control_and_bidi_characters_in_a_name_are_escaped_on_the_page(scene: Scene):
    scene.plant(HOSTILE_NAME, f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    assert "~/k\\x1b\\u202e.txt  aws-access-token ×1 (line 1)" in scene.page
    assert not {"\x1b", "\u202e"} & set(scene.page)


def test_a_file_that_vanishes_during_the_walk_is_counted(scene: Scene, monkeypatch: pytest.MonkeyPatch):
    class Vanished:
        name, path = "ghost.txt", str(scene.home / "ghost.txt")

        def stat(self, follow_symlinks: bool):
            raise FileNotFoundError(self.path)

    def vanished_listing(directory: Path) -> list[Vanished]:
        return [Vanished()]

    monkeypatch.setattr(scan_home, "listing", vanished_listing)
    assert scene.run() == 0
    assert "- gone during the walk: 1" in scene.page


def test_an_owner_without_a_name_is_shown_by_number():
    assert scan_home.owner_name(2**31 - 2) == str(2**31 - 2)


@pytest.mark.scanner
def test_the_installed_quality_finds_a_planted_key_and_judges_the_repeat_run_the_same(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
):
    assert shutil.which("quality"), "quality is not installed: CI installs the gate's release, a PC gets it from platform's bootstrap:hook"
    scene = Scene(tmp_path, monkeypatch, capsys)
    scene.plant("project/config.txt", f"first\nsecret = {FAKE_KEY}\n")
    scene.plant("project/readme.txt")
    for _ in range(2):
        assert scene.run() == 1
        assert "~/project/config.txt  aws-access-token ×1 (line 2)" in scene.page
        assert_value_free(FAKE_KEY, scene.streams(), scene.written())
