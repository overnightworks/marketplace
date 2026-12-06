from __future__ import annotations

import json
import os
import pwd
import re
import shutil
import stat
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import pytest

from hook_fixtures import install_fake
from script_under_test import REPOSITORY_ROOT, load_script


scan_home = load_script("scan_home", REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-security" / "scripts")

FAKE_KEY = "AK" + "IAQYLPMTYX3QZ5ABCD"  # assembled so this repository's own secret scan stays green
PEM_BODY_LINE = "MIIEowIBAAKCAQEA7bq3" + "x" * 44
HOSTILE_NAME = "k\x1b\u202e.txt"
SEGMENT_LENGTH = 8
SPARSE_MEGABYTES = 40

# A stand-in for quality that follows the handed-files contract: it reads the names on stdin, judges each file by
# content, prints rows by position and logs what it was handed. FAKE_MODE makes it hostile or old.
FAKE_QUALITY_BODY = '''
import json, os, re, signal, sys, time
arguments = sys.argv[1:]
mode = os.environ.get("FAKE_MODE", "")
if os.environ.get("GITHUB_ACTIONS") == "true":
    print("::stop-commands::" + "0" * 32)
if arguments == ["--version"]:
    print("quality " + os.environ.get("FAKE_VERSION", "0.30.0") + " · this repository's gate pins v0.30.0")
    sys.exit(0)
if arguments != ["secrets", "--files0-from", "-"] or mode == "old":
    sys.stderr.write("error: unknown command\\n")
    sys.exit(2)
names = [os.fsdecode(name) for name in sys.stdin.buffer.read().split(b"\\0")[:-1]]
tmpdir = os.environ.get("TMPDIR")
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(json.dumps({"names": names, "tmpdir": tmpdir, "cwd": os.getcwd(),
                          "scratch": sorted(os.listdir(tmpdir)) if tmpdir else None}) + "\\n")
if not names:
    print("✓ clean · 0 files · <1s")
    sys.exit(0)
if mode == "hang":
    time.sleep(30)
if mode == "interrupt":
    os.kill(os.getppid(), signal.SIGINT)
    time.sleep(30)
hits, gone, contents = [], [], []
for position, name in enumerate(names, 1):
    if name.endswith("vanishing.txt"):
        gone.append(position)
        continue
    text = open(name, "rb").read().decode("utf-8", "replace")
    contents.append(text)
    for number, line in enumerate(text.splitlines(), 1):
        if re.search("AK" + "IA[A-Z0-9]{16}", line):
            hits.append((position, number, "aws-access-token"))
        elif re.search("BEGIN [A-Z ]*PRIVATE KEY", line):
            hits.append((position, number, "private-key"))
echo = "".join(contents)
closing = "✓ clean · %d files · <1s" % len(names)
row = "  ! 1:1  secret         gitleaks rule aws-access-token · value not shown"
if mode == "garbage":
    print("surprise " + echo)
    sys.exit(0)
if mode == "invalid-utf8":
    sys.stdout.buffer.write(b"\\xff\\xfe" + echo.encode())
    sys.exit(0)
if mode in ("exit-three", "interrupted", "empty-failure"):
    sys.stderr.write(echo)
    print(closing if mode == "exit-three" else "", end="")
    sys.exit({"exit-three": 3, "interrupted": 130, "empty-failure": 2}[mode])
if mode == "silent-clean":
    sys.stderr.write(echo)
    sys.exit(0)
if mode == "clean-with-row":
    print(row + "\\n" + closing + echo)
    sys.exit(0)
if mode == "finding-without-closing":
    print(row)
    sys.exit(1)
if mode == "miscount-clean":
    print("✓ clean · %d files · <1s" % (len(names) + 1))
    sys.exit(0)
if mode == "miscount-findings":
    print(row + "\\n! 1 finding in 1 file · %d files clean · <1s" % len(names))
    sys.exit(1)
if mode == "stranger":
    print("  ! 99:1  secret         gitleaks rule aws-access-token · value not shown\\n! 1 finding in 1 file · <1s")
    sys.exit(1)
for position, number, rule in hits:
    print("  ! %d:%d  secret         gitleaks rule %s · value not shown" % (position, number, rule))
if hits:
    print("      fix: rotate it, then remove it from the file")
for position in gone:
    print("  ✗ %d  not checked    gone" % position)
if gone:
    sys.stderr.write("error: %d of %d files could not be checked\\n" % (len(gone), len(names)))
    sys.exit(2)
if hits:
    flagged = len({hit[0] for hit in hits})
    cleans = " · %d files clean" % (len(names) - flagged) if len(names) > flagged else ""
    print("! %d findings in %d files%s · <1s" % (len(hits), flagged, cleans))
    sys.exit(1)
print(closing)
'''


def pem_key() -> str:
    return "-----BEGIN " + "RSA PRIVATE KEY-----\n" + (PEM_BODY_LINE + "\n") * 6 + "-----END " + "RSA PRIVATE KEY-----\n"


def segments(value: str) -> set[str]:
    return {value[start:start + SEGMENT_LENGTH] for start in range(len(value) - SEGMENT_LENGTH + 1)}


class Scene:
    """A temporary home and state directory, a stand-in quality on PATH, an injected clock and the script's output."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
        self.root, self.monkeypatch, self.capsys = root, monkeypatch, capsys
        self.home = root / "home"
        self.state = root / "state"
        self.bin = root / "bin"
        self.log = root / "quality.log"
        self.home.mkdir()
        self.clock_offset = scan_home.MARK_SLACK_SECONDS  # the mark is then the real moment the run starts
        monkeypatch.setenv("FAKE_LOG", str(self.log))

    def install_fake(self) -> None:
        self.bin.mkdir()
        install_fake(self.bin, "quality", f"#!{sys.executable}\n{FAKE_QUALITY_BODY}")
        self.monkeypatch.setenv("PATH", f"{self.bin}{os.pathsep}{os.environ['PATH']}")

    def plant(self, relative: str, text: str = "nothing here\n") -> Path:
        path = self.home / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def run(self, *arguments: str, state: Path | None = None) -> int:
        self.log.write_text("")
        code = scan_home.main(["--home", str(self.home), "--state", str(state or self.state), *arguments],
                              clock=lambda: time.time() + self.clock_offset, collect_facts=lambda home: ())
        return code

    def streams(self) -> str:
        captured = self.capsys.readouterr()
        return captured.out + captured.err

    def calls(self) -> list[dict]:
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def handed(self) -> list[str]:
        """The home-relative names of the files handed over in the last run, in order, the page and state left out."""
        return [Path(name).relative_to(self.home).as_posix()
                for call in self.calls() for name in call["names"] if Path(name).is_relative_to(self.home)]

    @property
    def page(self) -> str:
        return (self.state / scan_home.PAGE_FILE).read_text()

    def written(self) -> str:
        return "".join(path.read_text(errors="replace") for path in self.state.rglob("*") if path.is_file())


@pytest.fixture
def scene(tmp_path, monkeypatch, capsys) -> Scene:
    scene = Scene(tmp_path, monkeypatch, capsys)
    scene.install_fake()
    return scene


def assert_value_free(value: str, *texts: str) -> None:
    leaked = [segment for segment in segments(value) for text in texts if segment in text]
    assert leaked == []


@pytest.mark.parametrize(
    ("relative", "text", "value", "row"),
    [
        ("notes/config.txt", f"first\nsecond\ntoken = {FAKE_KEY}\n", FAKE_KEY, "~/notes/config.txt:3  aws-access-token"),
        ("notes/id.pem", "header\n" + pem_key(), PEM_BODY_LINE, "~/notes/id.pem:2  private-key"),
    ],
    ids=["one-line key", "multi-line private key"],
)
def test_a_planted_key_is_reported_as_file_line_and_rule_and_no_value_is_written(scene, relative, text, value, row):
    scene.plant(relative, text)
    code = scene.run()
    streams = scene.streams()
    assert (code, row in scene.page) == (1, True)
    assert_value_free(value, streams, scene.written())
    assert not (scene.state / scan_home.SCRATCH_DIRECTORY).exists()


def test_a_run_on_a_github_runner_is_judged_like_any_other(scene, monkeypatch):
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    assert "~/notes/config.txt:1  aws-access-token" in scene.page


def test_an_interrupted_scan_says_so_in_one_line_keeps_the_earlier_state_and_empties_the_scratch(scene):
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    scene.run()
    kept = (scene.page, (scene.state / scan_home.STATE_FILE).read_text())

    scene.monkeypatch.setenv("FAKE_MODE", "interrupt")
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
def test_a_hostile_scanner_makes_the_script_fail_keep_no_state_and_quote_nothing(scene, monkeypatch, mode):
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    monkeypatch.setenv("FAKE_MODE", mode)
    code = scene.run()
    streams = scene.streams()
    assert code == 2
    assert not (scene.state / scan_home.PAGE_FILE).exists()
    assert not (scene.state / scan_home.STATE_FILE).exists()
    assert_value_free(FAKE_KEY, streams, scene.written())
    assert "surprise" not in streams


def test_a_hostile_scanner_leaves_the_earlier_page_and_state_as_they_were(scene, monkeypatch):
    scene.plant("notes/config.txt", f"token = {FAKE_KEY}\n")
    scene.run()
    kept = (scene.page, (scene.state / scan_home.STATE_FILE).read_text())
    monkeypatch.setenv("FAKE_MODE", "garbage")
    assert scene.run("--full") == 2
    assert kept == (scene.page, (scene.state / scan_home.STATE_FILE).read_text())


def test_a_scanner_that_does_not_finish_a_batch_in_time_fails_the_run(scene, monkeypatch):
    scene.plant("notes/a.txt")
    monkeypatch.setenv("FAKE_MODE", "hang")
    monkeypatch.setattr(scan_home, "BATCH_TIMEOUT_SECONDS", 0.5)
    assert scene.run() == 2
    assert "in time" in scene.streams()


@pytest.mark.parametrize("problem", ["missing", "not startable", "old"])
def test_a_missing_or_older_quality_exits_two_naming_the_upgrade_and_writes_no_state(scene, monkeypatch, problem):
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
def test_a_store_planted_readable_is_never_handed_over_and_is_listed_by_name_mode_owner_and_date(scene, store):
    path = scene.plant(store, f"token = {FAKE_KEY}\n")
    path.chmod(0o640)
    assert scene.run() == 0
    assert scene.handed() == []
    listed = [line for line in scene.page.splitlines() if line.startswith("- ~/") and "  mode " in line]
    assert len(listed) == 1
    assert re.search(r"  mode [0-7]{3,4}  ", listed[0])
    assert pwd.getpwuid(os.getuid()).pw_name in listed[0]
    assert datetime.fromtimestamp(path.stat().st_mtime, UTC).strftime("%Y-%m-%d") in listed[0]


def test_a_directory_store_is_one_line_however_many_files_it_holds(scene):
    for number in range(3):
        scene.plant(f".ssh/key{number}")
    scene.run()
    assert len([line for line in scene.page.splitlines() if "~/.ssh" in line]) == 1


def test_directories_links_big_and_special_files_are_left_unopened_and_counted_by_reason(scene):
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


def test_only_changed_files_are_handed_over_and_a_new_status_change_time_counts(scene):
    for name in ("a.txt", "b.txt", "c.txt"):
        scene.plant(name)
    assert scene.run() == 0
    assert sorted(scene.handed()) == ["a.txt", "b.txt", "c.txt"]
    scene.plant("a.txt", "changed\n")
    os.utime(scene.home / "b.txt", (1_000_000, 1_000_000))  # an old mtime, a new ctime
    assert scene.run() == 0
    assert sorted(scene.handed()) == ["a.txt", "b.txt"]
    assert "- scan: changed files since " in scene.page


def test_a_finding_stands_at_the_new_path_after_a_parent_rename_and_leaves_when_its_file_is_clean_or_gone(scene):
    scene.plant("old/config.txt", f"token = {FAKE_KEY}\n")
    scene.plant("keep/other.txt", f"token = {FAKE_KEY}\n")
    scene.plant("gone/third.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    (scene.home / "old").rename(scene.home / "new")
    (scene.home / "gone" / "third.txt").unlink()
    assert scene.run() == 1
    assert scene.handed() == []
    assert "~/new/config.txt:1  aws-access-token" in scene.page
    assert "~/old" not in scene.page
    assert "third.txt" not in scene.page
    scene.plant("new/config.txt", "clean now\n")
    scene.run()
    assert "~/new/config.txt" not in scene.page
    assert "~/keep/other.txt:1  aws-access-token" in scene.page


@pytest.mark.parametrize(
    ("destination", "row"),
    [
        (".cache/deep/moved", "~/.cache/deep/moved/key.txt:1  aws-access-token"),
        ("node_modules/moved", "~/node_modules/moved/key.txt:1  aws-access-token"),
        (None, "~/work/key.txt:1  aws-access-token"),
    ],
    ids=["pruned cache", "pruned dependencies", "directory that became a profile"],
)
def test_a_finding_stands_when_its_file_moves_where_the_walk_does_not_open_or_its_directory_stops_being_opened(
    scene, destination, row,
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
def test_a_finding_leaves_when_its_file_moves_into_a_store_the_walk_never_opens(scene, destination):
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    scene.plant(f"{destination}/other.txt")
    scene.plant(f"{destination}/Cookies")
    (scene.home / "work" / "key.txt").rename(scene.home / destination / "key.txt")
    assert scene.run() == 0
    assert "key.txt" not in scene.page
    assert scene.handed() == []


def test_a_finding_leaves_when_another_file_takes_its_path_and_the_scan_finds_it_clean(scene):
    scene.plant("work/key.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    (scene.home / "work" / "saved.txt").write_text("clean now\n")
    (scene.home / "work" / "saved.txt").replace(scene.home / "work" / "key.txt")
    assert scene.run() == 0
    assert "key.txt" not in scene.page


def test_a_finding_leaves_when_its_file_is_gone_although_directories_stay_unopened(scene):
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
def test_a_finding_leaves_when_the_locating_pass_meets_an_unreadable_directory_under_a_pruned_one(scene, mode, counted):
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


def test_a_file_the_scanner_could_not_read_is_counted_and_handed_again_on_the_next_run(scene):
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
def test_the_scan_runs_in_batches_bounded_by_the_size_of_the_copies(scene, files):
    for name, size in files:
        with (scene.home / name).open("wb") as handle:
            handle.truncate(size)
    assert scene.run() == 0
    batches = [call["names"] for call in scene.calls() if call["names"] and Path(call["names"][0]).is_relative_to(scene.home)]
    assert [len(batch) for batch in batches] == [len(files) - 1, 1]


def test_quality_runs_with_its_scratch_in_a_private_directory_the_script_empties_at_its_start(scene):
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


def test_the_script_scans_its_own_page_and_state_before_keeping_them(scene):
    scene.plant(f"{FAKE_KEY}.txt", f"token = {FAKE_KEY}\n")
    assert scene.run() == 2
    assert "nothing was kept" in scene.streams()
    assert not (scene.state / scan_home.PAGE_FILE).exists()
    assert_value_free(FAKE_KEY, scene.written())


def test_the_state_directory_inside_the_home_is_not_scanned(scene):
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
    scene, monkeypatch, reason, arguments, advance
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


@pytest.mark.parametrize("damage", ["not json", json.dumps({"version": 99})], ids=["unreadable", "other version"])
def test_a_state_file_that_is_not_this_scripts_stops_the_run_and_is_left_alone(scene, damage):
    scene.state.mkdir()
    (scene.state / scan_home.STATE_FILE).write_text(damage)
    assert scene.run() == 2
    assert "remove it to start over" in scene.streams()
    assert (scene.state / scan_home.STATE_FILE).read_text() == damage


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads every directory")
@pytest.mark.parametrize(
    ("mode", "counted"), [(0, "directories not readable"), (0o600, "entries not readable")],
    ids=["no access", "listable but not enterable"],
)
def test_an_unreadable_directory_is_counted_and_keeps_the_findings_below_it(scene, mode, counted):
    scene.plant("locked/config.txt", f"token = {FAKE_KEY}\n")
    scene.run()
    (scene.home / "locked").chmod(mode)
    try:
        assert scene.run() == 1
        assert f"- {counted}: 1" in scene.page
        assert "~/locked/config.txt:1  aws-access-token" in scene.page
    finally:
        (scene.home / "locked").chmod(0o700)


def test_a_missing_home_exits_two_and_leaves_the_earlier_page(scene):
    scene.plant("a.txt")
    scene.run()
    kept = scene.page
    scene.home.rename(scene.root / "moved")
    assert scene.run() == 2
    assert "error: " in scene.streams()
    assert scene.page == kept


@pytest.mark.parametrize("foreign", ["scratch/mine.txt", "notes.txt"], ids=["a scratch of the operator's", "a stray file"])
def test_a_state_directory_holding_anything_not_the_scripts_is_refused_and_left_untouched(scene, foreign):
    kept = scene.state / foreign
    kept.parent.mkdir(parents=True)
    kept.write_text("mine")
    scene.state.chmod(0o755)
    assert scene.run() == 2
    assert "are not this script's" in scene.streams()
    assert kept.read_text() == "mine"
    assert stat.S_IMODE(scene.state.stat().st_mode) == 0o755
    assert not (scene.state / scan_home.PAGE_FILE).exists()


def test_control_and_bidi_characters_in_a_name_are_escaped_on_the_page(scene):
    scene.plant(HOSTILE_NAME, f"token = {FAKE_KEY}\n")
    assert scene.run() == 1
    assert "~/k\\x1b\\u202e.txt:1" in scene.page
    assert not {"\x1b", "\u202e"} & set(scene.page)


def test_a_file_that_vanishes_during_the_walk_is_counted(scene, monkeypatch):
    class Vanished:
        name, path = "ghost.txt", str(scene.home / "ghost.txt")

        def stat(self, follow_symlinks):
            raise FileNotFoundError(self.path)

    monkeypatch.setattr(scan_home, "listing", lambda directory: [Vanished()])
    assert scene.run() == 0
    assert "- gone during the walk: 1" in scene.page


def test_an_owner_without_a_name_is_shown_by_number():
    assert scan_home.owner_name(2**31 - 2) == str(2**31 - 2)


def test_the_state_and_the_home_default_to_the_users_own(scene, monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(scene.home))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "xdg"))
    assert scan_home.main([]) == 0
    assert (tmp_path / "xdg" / "pc-security" / scan_home.PAGE_FILE).is_file()
    monkeypatch.delenv("XDG_STATE_HOME")
    assert scan_home.main([]) == 0
    assert (scene.home / ".local" / "state" / "pc-security" / scan_home.PAGE_FILE).is_file()


@pytest.mark.scanner
def test_the_installed_quality_finds_a_planted_key_and_judges_the_repeat_run_the_same(tmp_path, monkeypatch, capsys):
    assert shutil.which("quality"), "quality is not installed: CI installs the gate's release, a PC gets it from platform's bootstrap:hook"
    scene = Scene(tmp_path, monkeypatch, capsys)
    scene.plant("project/config.txt", f"first\nsecret = {FAKE_KEY}\n")
    scene.plant("project/readme.txt")
    for _ in range(2):
        assert scene.run() == 1
        assert "~/project/config.txt:2  aws-access-token" in scene.page
        assert_value_free(FAKE_KEY, scene.streams(), scene.written())
