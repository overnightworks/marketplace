from __future__ import annotations

import itertools
import os
import re
import stat
import sys
import time
from pathlib import Path

import pytest

from hook_fixtures import install_fake
from quality_fixtures import FAKE_KEY, FAKE_QUALITY_BODY
from script_under_test import REPOSITORY_ROOT, load_script


SKILLS = REPOSITORY_ROOT / "plugins" / "atelier" / "skills"
scan_home = load_script("scan_home", SKILLS / "pc-security" / "scripts")
tidy_home = load_script("tidy_home", SKILLS / "pc-tidy" / "scripts")

DAY = 24 * 3600
LONG_AGO = 300 * DAY
STALE = 200 * DAY
UNPLACED = "Entries no row of the README names"
MISPLACED = "Misplaced in ~/git/tmp"
STALE_ROWS = "Rows that name nothing that exists"

README_TABLE = """# Home

Rule text that is not a table.

| Ordner | Inhalt | Wer braucht es |
|---|---|---|
| `git/` | repositories and `<repository>-worktrees/` | everyone |
| `notes`, `archive/2020`, `~/docs/` | writing | me |
| `git/special` | a checkout kept apart | me |
| `ghost`, `gone/dir` | rows whose paths are gone | nobody |

Text after the table, with a `stray` span in it.

## Secrets

| Datei | Zweck |
|---|---|
| `.keys/token` | a key |

## Shell-Dateien

`.profile` (loaded at login)
- `.aliases` also

## Was hier nicht mehr liegt

`stray.txt` was removed once.
"""


class Scene:
    """A temporary home laid out like the operator's, a stand-in quality on PATH and the script's output."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
        self.root, self.monkeypatch, self.capsys = root, monkeypatch, capsys
        self.home = root / "home"
        self.state = root / "state"
        self.log = root / "quality.log"
        self.home.mkdir()
        monkeypatch.setenv("FAKE_LOG", str(self.log))
        bin_directory = root / "bin"
        bin_directory.mkdir()
        install_fake(bin_directory, "quality", f"#!{sys.executable}\n{FAKE_QUALITY_BODY}")
        monkeypatch.setenv("PATH", f"{bin_directory}{os.pathsep}{os.environ['PATH']}")

    def plant(self, relative: str, text: str = "nothing here\n") -> Path:
        path = self.home / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def age(self, path: Path, seconds: float) -> None:
        moment = time.time() - seconds
        for member in [path, *path.rglob("*")]:
            os.utime(member, (moment, moment), follow_symlinks=False)

    def checkout(self, name: str, anchor_age: float = LONG_AGO) -> Path:
        head = self.plant(f"git/{name}/.git/HEAD", "ref: refs/heads/main\n")
        self.age(head, anchor_age)
        return head.parents[1]

    def furnish(self) -> None:
        self.plant("README.md", README_TABLE)
        self.plant("notes/today.txt")
        self.plant("archive/2020/old.txt")
        self.plant("docs/page.txt")
        self.plant("stray.txt")
        self.plant("old-dir/data.bin")
        self.age(self.home / "old-dir", STALE)
        self.plant("fresh-dir/data.bin")
        self.plant("secret-dir/key.txt", f"token = {FAKE_KEY}\n")
        self.plant(".npm/cache.json")
        self.plant("alpha-notes/a.txt")
        self.plant("echo-work/a.txt")
        self.age(self.home / "echo-work", LONG_AGO - 60)
        self.checkout("alpha")
        self.plant("git/alpha-worktrees/issue/a.txt")
        self.plant("git/beta-worktrees/issue/a.txt")
        self.plant("git/loose/a.txt")
        self.plant("git/special/a.txt")
        self.plant("git/tmp/alpha/1451/evidence.txt")
        self.plant("git/tmp/alpha/scratch/a.txt")
        self.plant("git/tmp/wanderer/a.txt")
        self.plant("git/tmp/loose.txt")

    def run(self, *arguments: str, clock=time.time) -> int:
        self.log.write_text("")
        return tidy_home.main(["--home", str(self.home), "--state", str(self.state), *arguments], clock=clock)

    def streams(self) -> str:
        captured = self.capsys.readouterr()
        return captured.out + captured.err

    @property
    def page(self) -> str:
        return (self.state / scan_home.TIDY_PAGE_FILE).read_text()

    def listed(self, heading: str) -> list[str]:
        section = self.page.split(f"## {heading}\n", 1)[1].split("\n## ", 1)[0]
        return re.findall(r"^### (.*)$", section, re.MULTILINE)

    def entry(self, name: str) -> str:
        return re.search(rf"^### {re.escape(name)}$(.*?)(?=^##)", self.page, re.MULTILINE | re.DOTALL)[1]

    def handed(self) -> set[str]:
        return {line for line in self.log.read_text().replace('"', " ").split() if line.startswith(str(self.home))}


@pytest.fixture
def scene(tmp_path, monkeypatch, capsys) -> Scene:
    return Scene(tmp_path, monkeypatch, capsys)


@pytest.fixture
def furnished(scene) -> Scene:
    scene.furnish()
    return scene


def snapshot(home: Path) -> dict[str, tuple[float, int]]:
    return {str(path): (path.lstat().st_mtime, path.lstat().st_size) for path in [home, *home.rglob("*")]}


def test_the_page_lists_exactly_the_entries_no_row_names_and_no_checkout_or_live_worktrees_directory_owns(furnished):
    furnished.run()
    assert furnished.listed(UNPLACED) == [
        "~/.npm", "~/alpha-notes", "~/echo-work", "~/fresh-dir", "~/old-dir", "~/secret-dir", "~/stray.txt",
        "~/git/beta-worktrees", "~/git/loose",
    ]


def test_the_page_lists_exactly_the_misplaced_entries_of_the_kept_files_directory(furnished):
    furnished.run()
    assert furnished.listed(MISPLACED) == ["~/git/tmp/alpha/scratch", "~/git/tmp/loose.txt", "~/git/tmp/wanderer"]


def test_a_row_naming_a_path_that_does_not_exist_is_proposed_for_removal(furnished):
    furnished.run()
    stale = furnished.page.split(f"## {STALE_ROWS}\n", 1)[1]
    assert re.findall(r"^- (\S+):", stale, re.MULTILINE) == ["ghost", "gone/dir", ".keys/token", ".profile", ".aliases"]


def test_a_readme_whose_rows_all_name_something_has_no_stale_rows(scene):
    scene.plant("README.md", "| Ordner | Inhalt |\n|---|---|\n| `here` | x |\n")
    scene.plant("here/a.txt")
    assert scene.run() == 0
    assert scene.listed(UNPLACED) == []
    assert scene.page.count("- none") == 3


def test_places_come_from_every_table_and_from_lines_outside_tables_but_not_from_the_removed_section(scene):
    scene.plant("README.md", README_TABLE)
    assert tidy_home.readme_places(scene.home) == (
        "git", "notes", "archive/2020", "docs", "git/special", "ghost", "gone/dir", ".keys/token", ".profile", ".aliases",
    )


def test_a_home_without_a_git_directory_lists_only_its_own_entries(scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("stray.txt")
    assert scene.run() == 0
    assert scene.listed(UNPLACED) == ["~/stray.txt"]
    assert scene.listed(MISPLACED) == []


def test_every_listed_entry_carries_its_size_its_last_change_and_a_creator_hint_that_says_it_is_a_guess(furnished):
    furnished.run()
    for name in furnished.listed(UNPLACED) + furnished.listed(MISPLACED):
        block = furnished.entry(name)
        assert re.search(r"- size: \d+ B|KiB|MiB", block), name
        assert re.search(r"last change: \d{4}-\d\d-\d\d \d\d:\d\d UTC", block), name
        assert "- creator (guess: " in block, name


@pytest.mark.parametrize(("name", "hint"), [
    ("~/.npm", "guess: npm keeps this itself"),
    ("~/alpha-notes", "guess: the name starts with the repository alpha"),
    ("~/echo-work", "guess: its last change lies within 10 minutes of work in the repository alpha"),
    ("~/stray.txt", "guess: no hint in its name or date"),
])
def test_creator_hints_come_from_the_name_the_date_and_the_nearby_repositories(furnished, name, hint):
    furnished.run()
    assert f"- creator ({hint})" in furnished.entry(name)


@pytest.mark.parametrize(("name", "proposal"), [
    ("~/.npm", "add to the README"),
    ("~/old-dir", "move to the Trash later: nothing in it changed for 90 days"),
    ("~/fresh-dir", "keep"),
    ("~/git/tmp/wanderer", "move to the Trash later: kept files belong in `<repository>/<item>`"),
    ("~/secret-dir", "keep: it changed within 90 days; a secret stands in it: rotate the key first"),
])
def test_each_entry_gets_one_proposal(furnished, name, proposal):
    furnished.run()
    assert f"- proposal: {proposal}" in furnished.entry(name)


def test_an_unknown_entry_is_scanned_through_the_wrapper_and_a_secret_shows_as_file_line_and_rule_only(furnished):
    assert furnished.run() == 1
    assert "~/secret-dir/key.txt:1  aws-access-token" in furnished.entry("~/secret-dir")
    assert "secrets (file, line and rule; a value is never shown): 1" in furnished.entry("~/secret-dir")
    streams = furnished.streams()
    assert "secrets standing: 1" in streams
    assert FAKE_KEY not in furnished.page + streams


def test_only_the_unknown_entries_are_handed_to_the_scanner(furnished):
    furnished.run()
    handed = {Path(name).relative_to(furnished.home).parts[0] for name in furnished.handed()}
    assert "notes" not in handed
    assert "secret-dir" in handed


def test_a_store_among_the_unknown_entries_is_listed_and_never_handed_over(scene):
    scene.plant("README.md", README_TABLE)
    scene.plant(".ssh/id_demo", f"token = {FAKE_KEY}\n")
    assert scene.run() == 0
    assert scene.listed(UNPLACED) == ["~/.ssh"]
    assert scene.handed() == set()
    assert "- not scanned, links" not in scene.page


def test_nothing_in_the_home_is_deleted_moved_or_changed(furnished):
    before = snapshot(furnished.home)
    furnished.run()
    assert snapshot(furnished.home) == before


def test_the_page_is_private_and_lies_in_the_security_state_directory(furnished):
    furnished.run()
    assert stat.S_IMODE((furnished.state / scan_home.TIDY_PAGE_FILE).stat().st_mode) == 0o600
    assert stat.S_IMODE(furnished.state.stat().st_mode) == 0o700


def test_the_two_pages_share_one_state_directory_in_either_order(furnished):
    scene = furnished
    scene.run()
    scene.plant("README.md", README_TABLE + "\n")
    assert scan_home.main(["--home", str(scene.home), "--state", str(scene.state)], collect_facts=lambda home: ()) == 1
    assert {path.name for path in scene.state.iterdir()} == {scan_home.PAGE_FILE, scan_home.STATE_FILE, scan_home.TIDY_PAGE_FILE}
    assert scene.run() == 1


def test_platform_cleaned_paths_count_in_no_size(scene):
    scene.plant(".cache/uv/blob", "x" * 400_000)
    extent = tidy_home.measure(scene.home / ".cache", scene.home, time.time)
    assert extent.size < 100_000
    assert extent.complete


def test_a_size_that_outlasts_its_time_is_not_measured_to_the_end(scene):
    scene.plant("tree/deep/a.txt")
    ticks = itertools.count(0, 15)
    extent = tidy_home.measure(scene.home / "tree", scene.home, lambda: next(ticks))
    assert not extent.complete


def test_the_page_says_when_a_size_is_not_measured_to_the_end(scene, monkeypatch):
    scene.plant("README.md", README_TABLE)
    scene.plant("stray.txt")
    monkeypatch.setattr(tidy_home, "measure", lambda root, home, clock: tidy_home.Extent(2048, 0.0, False))
    scene.run()
    assert "- size: 2 KiB or more (not measured to the end);" in scene.entry("~/stray.txt")


def test_an_unreadable_directory_makes_its_size_incomplete(scene):
    scene.plant("closed/a.txt")
    (scene.home / "closed").chmod(0)
    try:
        assert not tidy_home.measure(scene.home / "closed", scene.home, time.time).complete
    finally:
        (scene.home / "closed").chmod(0o700)


@pytest.mark.parametrize(("size", "text"), [(0, "0 B"), (2048, "2 KiB"), (3 * 1024**2, "3 MiB"), (5 * 1024**3, "5.0 GiB")])
def test_sizes_read_in_the_largest_fitting_unit(size, text):
    assert tidy_home.readable_size(size) == text


@pytest.mark.parametrize("readme", [None, "no table in here\n", "| only | a header |\n|---|---|\n"],
                         ids=["no README", "no table", "a table without a place"])
def test_a_readme_that_cannot_be_used_fails_the_run_and_keeps_no_page(scene, readme):
    if readme is not None:
        scene.plant("README.md", readme)
    assert scene.run() == 2
    assert "error: " in scene.streams()
    assert not (scene.state / scan_home.TIDY_PAGE_FILE).exists()


def test_an_older_quality_exits_two_and_keeps_no_page(furnished, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "old")
    assert furnished.run() == 2
    assert "error: quality" in furnished.streams()
    assert not (furnished.state / scan_home.TIDY_PAGE_FILE).exists()


def test_an_interrupted_run_says_so_and_keeps_no_page(furnished, monkeypatch):
    monkeypatch.setenv("FAKE_MODE", "interrupt")
    assert furnished.run() == 130
    assert "interrupted: nothing was kept" in furnished.streams()
    assert not (furnished.state / scan_home.TIDY_PAGE_FILE).exists()


def test_an_unreadable_readme_exits_two_naming_the_system_reason(scene):
    scene.plant("README.md", README_TABLE)
    (scene.home / "README.md").chmod(0)
    try:
        assert scene.run() == 2
        assert "could not be read or the page written" in scene.streams()
    finally:
        (scene.home / "README.md").chmod(0o600)


def test_a_hostile_name_is_escaped_on_the_page(scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("k\x1b\u202e.txt")
    scene.run()
    assert "~/k\\x1b\\u202e.txt" in scene.page
    assert not {"\x1b", "\u202e"} & set(scene.page)


def test_the_state_and_the_home_default_to_the_users_own(scene, monkeypatch, tmp_path):
    scene.plant("README.md", README_TABLE)
    monkeypatch.setenv("HOME", str(scene.home))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "xdg"))
    assert tidy_home.main([]) == 0
    assert (tmp_path / "xdg" / "pc-security" / scan_home.TIDY_PAGE_FILE).is_file()
    monkeypatch.delenv("XDG_STATE_HOME")
    assert tidy_home.main([]) == 0
    assert (scene.home / ".local" / "state" / "pc-security" / scan_home.TIDY_PAGE_FILE).is_file()
