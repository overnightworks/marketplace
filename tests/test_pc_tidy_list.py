from __future__ import annotations

import itertools
import os
import re
import stat
import time
from collections.abc import Callable
from pathlib import Path

import pytest

from quality_fixtures import FAKE_KEY, HomeScene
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


class Scene(HomeScene):
    """A temporary home laid out like the operator's, a stand-in quality on PATH and the script's output."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
        super().__init__(root, monkeypatch, capsys)
        self.install_fake()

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

    def run(self, *arguments: str, clock: Callable[[], float]=time.time) -> int:
        self.log.write_text("")
        return tidy_home.main(["--home", str(self.home), "--state", str(self.state), *arguments], clock=clock)

    @property
    def page(self) -> str:
        return (self.state / scan_home.TIDY_PAGE_FILE).read_text()

    def listed(self, heading: str) -> list[str]:
        section = self.page.split(f"## {heading}\n", 1)[1].split("\n## ", 1)[0]
        return re.findall(r"^### (.*)$", section, re.MULTILINE)

    def entry(self, name: str) -> str:
        found = re.search(rf"^### {re.escape(name)}$(.*?)(?=^##)", self.page, re.MULTILINE | re.DOTALL)
        assert found, name
        return found[1]

    def handed(self) -> set[str]:
        return {line for line in self.log.read_text().replace('"', " ").split() if line.startswith(str(self.home))}


@pytest.fixture
def scene(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Scene:
    return Scene(tmp_path, monkeypatch, capsys)


@pytest.fixture
def furnished(scene: Scene) -> Scene:
    scene.furnish()
    return scene


def snapshot(home: Path) -> dict[str, tuple[float, int]]:
    return {str(path): (path.lstat().st_mtime, path.lstat().st_size) for path in [home, *home.rglob("*")]}


def test_the_page_lists_exactly_the_entries_no_row_names_and_no_checkout_or_live_worktrees_directory_owns(furnished: Scene):
    furnished.run()
    assert furnished.listed(UNPLACED) == [
        "~/.npm", "~/alpha-notes", "~/echo-work", "~/fresh-dir", "~/old-dir", "~/secret-dir", "~/stray.txt",
        "~/git/beta-worktrees", "~/git/loose",
    ]


def test_the_page_lists_exactly_the_misplaced_entries_of_the_kept_files_directory(furnished: Scene):
    furnished.run()
    assert furnished.listed(MISPLACED) == ["~/git/tmp/alpha/scratch", "~/git/tmp/loose.txt", "~/git/tmp/wanderer"]


def test_a_row_naming_a_path_that_does_not_exist_is_proposed_for_removal(furnished: Scene):
    furnished.run()
    stale = furnished.page.split(f"## {STALE_ROWS}\n", 1)[1]
    assert re.findall(r"^- (\S+):", stale, re.MULTILINE) == ["ghost", "gone/dir", ".keys/token", ".profile", ".aliases"]


def test_a_readme_whose_rows_all_name_something_has_no_stale_rows(scene: Scene):
    scene.plant("README.md", "| Ordner | Inhalt |\n|---|---|\n| `here` | x |\n")
    scene.plant("here/a.txt")
    assert scene.run() == 0
    assert scene.listed(UNPLACED) == []
    assert scene.page.count("- none") == 3


def test_a_home_without_a_git_directory_lists_only_its_own_entries(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("stray.txt")
    assert scene.run() == 0
    assert scene.listed(UNPLACED) == ["~/stray.txt"]
    assert scene.listed(MISPLACED) == []


def test_every_listed_entry_carries_its_size_its_last_change_and_a_creator_hint_that_says_it_is_a_guess(furnished: Scene):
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
def test_creator_hints_come_from_the_name_the_date_and_the_nearby_repositories(furnished: Scene, name: str, hint: str):
    furnished.run()
    assert f"- creator ({hint})" in furnished.entry(name)


@pytest.mark.parametrize(("name", "proposal"), [
    ("~/.npm", "add to the README"),
    ("~/old-dir", "move to the Trash: nothing in it changed for 90 days"),
    ("~/fresh-dir", "keep"),
    ("~/git/tmp/wanderer", "move to the Trash: kept files belong in `<repository>/<item>`"),
    ("~/secret-dir", "keep: it changed within 90 days; a secret stands in it: rotate the key first"),
])
def test_each_entry_gets_one_proposal(furnished: Scene, name: str, proposal: str):
    furnished.run()
    assert f"- proposal: {proposal}" in furnished.entry(name)


@pytest.mark.parametrize(("planted", "name", "proposal"), [
    (".gitconfig", "~/.gitconfig", "add to the README"),
    (".ssh/id_demo", "~/.ssh", "keep"),
    (".config/gh/hosts.yml", "~/.config", "keep"),
    (".docker/config.json", "~/.docker", "keep"),
    ("browser-data/Default/Cookies", "~/browser-data", "keep"),
    ("old-notes/a.txt", "~/old-notes", "move to the Trash"),
], ids=["hidden-file", "key-store", "holds-key-store", "tool-state-holding-key-store", "browser-profile", "plain-visible"])
def test_a_stale_entry_is_proposed_for_the_trash_only_when_it_is_visible_and_holds_no_key_store_or_profile(
    scene: Scene, planted: str, name: str, proposal: str,
):
    scene.plant("README.md", README_TABLE)
    path = scene.plant(planted)
    scene.age(scene.home / path.relative_to(scene.home).parts[0], STALE)
    assert scene.run() == 0
    assert f"- proposal: {proposal}" in scene.entry(name)


def test_an_unknown_entry_is_scanned_through_the_wrapper_and_a_secret_shows_as_one_line_per_file_and_never_a_value(furnished: Scene):
    furnished.plant("secret-dir/key.txt", f"token = {FAKE_KEY}\n" * 5)
    assert furnished.run() == 1
    entry = furnished.entry("~/secret-dir")
    assert "  - ~/secret-dir/key.txt  aws-access-token ×5 (lines 1, 2, 3, ...)\n" in entry
    assert "secrets (files with a finding; a value is never shown): 1" in entry
    streams = furnished.streams()
    assert "secrets standing: 1" in streams
    assert FAKE_KEY not in furnished.page + streams


def test_a_key_in_an_entry_name_refuses_the_tidy_page_by_line_section_and_rule_and_keeps_nothing(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant(f"{FAKE_KEY}.txt")
    assert scene.run() == 2
    streams = scene.streams()
    assert re.search(
        r"error: the self-check refused tidy\.md \(hit at line \d+ in section entries-no-row-of-the-readme-names "
        r"by rule aws-access-token\); nothing was kept, the next run repeats the scan\n", streams,
    ), streams
    written = "".join(path.read_text(errors="replace") for path in scene.state.rglob("*") if path.is_file())
    assert (FAKE_KEY in streams + written, (scene.state / scan_home.TIDY_PAGE_FILE).exists()) == (False, False)


def test_only_the_unknown_entries_are_handed_to_the_scanner(furnished: Scene):
    furnished.run()
    handed = {Path(name).relative_to(furnished.home).parts[0] for name in furnished.handed()}
    assert "notes" not in handed
    assert "secret-dir" in handed


def test_a_store_among_the_unknown_entries_is_listed_and_never_handed_over(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant(".ssh/id_demo", f"token = {FAKE_KEY}\n")
    assert scene.run() == 0
    assert scene.listed(UNPLACED) == ["~/.ssh"]
    assert scene.handed() == set()
    assert "- not scanned, links" not in scene.page


def test_nothing_in_the_home_is_deleted_moved_or_changed(furnished: Scene):
    before = snapshot(furnished.home)
    furnished.run()
    assert snapshot(furnished.home) == before


def test_the_page_is_private_and_lies_in_the_security_state_directory(furnished: Scene):
    furnished.run()
    assert stat.S_IMODE((furnished.state / scan_home.TIDY_PAGE_FILE).stat().st_mode) == 0o600
    assert stat.S_IMODE(furnished.state.stat().st_mode) == 0o700


def test_the_two_pages_share_one_state_directory_in_either_order(furnished: Scene):
    scene = furnished
    scene.run()
    scene.plant("README.md", README_TABLE + "\n")
    def no_facts(home: Path) -> tuple[()]:
        return ()

    assert scan_home.main(["--home", str(scene.home), "--state", str(scene.state)], collect_facts=no_facts) == 1
    assert {path.name for path in scene.state.iterdir()} == {scan_home.PAGE_FILE, scan_home.STATE_FILE, scan_home.TIDY_PAGE_FILE}
    assert scene.run() == 1


def test_platform_cleaned_paths_count_in_no_size(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant(".cache/uv/blob", "x" * 400_000)
    scene.run()
    found = re.search(r"- size: (\d+) (B|KiB);", scene.entry("~/.cache"))
    assert found
    assert int(found[1]) < 100


def test_the_page_says_when_a_size_is_not_measured_to_the_end(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("tree/deep/a.txt")
    ticks = itertools.count(0, 15)
    scene.run(clock=lambda: next(ticks))
    assert "or more (not measured to the end);" in scene.entry("~/tree")


def test_an_entry_not_measured_to_the_end_is_never_proposed_for_the_trash(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("old-notes/deep/a.txt")
    scene.age(scene.home / "old-notes", STALE)
    ticks = itertools.count(time.time(), 15)
    scene.run(clock=lambda: next(ticks))
    assert "- proposal: keep: not measured to the end" in scene.entry("~/old-notes")


def test_an_unreadable_directory_makes_its_size_incomplete(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("closed/a.txt")
    (scene.home / "closed").chmod(0)
    try:
        scene.run()
        assert "or more (not measured to the end);" in scene.entry("~/closed")
    finally:
        (scene.home / "closed").chmod(0o700)


@pytest.mark.parametrize(("size", "text"), [(0, "0 B"), (2048, "2 KiB"), (3 * 1024**2, "3 MiB"), (5 * 1024**3, "5.0 GiB")])
def test_sizes_read_in_the_largest_fitting_unit(size: int, text: str):
    assert tidy_home.readable_size(size) == text


@pytest.mark.parametrize("readme", [None, "no table in here\n", "| only | a header |\n|---|---|\n", b"| Ordner |\n| `\xff` |\n"],
                         ids=["no README", "no table", "a table without a place", "not UTF-8"])
def test_a_readme_that_cannot_be_used_fails_the_run_and_keeps_no_page(scene: Scene, readme: str | bytes | None):
    if isinstance(readme, bytes):
        (scene.home / "README.md").write_bytes(readme)
    elif readme is not None:
        scene.plant("README.md", readme)
    assert scene.run() == 2
    assert "error: " in scene.streams()
    assert not (scene.state / scan_home.TIDY_PAGE_FILE).exists()


@pytest.mark.parametrize(
    ("mode", "code", "said"),
    [("old", 2, "error: quality"), ("interrupt", 130, "interrupted: nothing was kept")],
    ids=["an older quality", "an interrupted run"],
)
def test_a_run_that_cannot_finish_says_so_and_keeps_no_page(
    furnished: Scene, monkeypatch: pytest.MonkeyPatch, mode: str, code: int, said: str,
):
    monkeypatch.setenv("FAKE_MODE", mode)
    assert furnished.run() == code
    assert said in furnished.streams()
    assert not (furnished.state / scan_home.TIDY_PAGE_FILE).exists()


def test_an_unreadable_readme_exits_two_naming_the_system_reason(scene: Scene):
    scene.plant("README.md", README_TABLE)
    (scene.home / "README.md").chmod(0)
    try:
        assert scene.run() == 2
        assert "could not be read or the page written" in scene.streams()
    finally:
        (scene.home / "README.md").chmod(0o600)


def test_a_hostile_name_is_escaped_on_the_page(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.plant("k\x1b\u202e.txt")
    scene.run()
    assert "~/k\\x1b\\u202e.txt" in scene.page
    assert not {"\x1b", "\u202e"} & set(scene.page)


def test_a_hostile_checkout_name_is_escaped_in_the_creator_hint(scene: Scene):
    scene.plant("README.md", README_TABLE)
    scene.checkout("rep\x1b\u202eo")
    scene.plant("rep\x1b\u202eo-notes/a.txt")
    scene.run()
    assert "the name starts with the repository rep\\x1b\\u202eo" in scene.page
    assert not {"\x1b", "\u202e"} & set(scene.page)
