from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from hook_fixtures import install_fake
from quality_fixtures import HomeScene
from script_under_test import REPOSITORY_ROOT, load_script

trash_entries = load_script("trash_entries", REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-tidy" / "scripts")

README = """# Home

| Ordner | Inhalt |
|---|---|
| `git/` | repositories |
| `notes` | writing |
| `now-placed` | placed since the page was kept |
"""
PLATFORM_SSH_ORIGIN = "git@github.com:overnightworks/platform.git"
PLATFORM_HTTPS_ORIGIN = "https://github.com/overnightworks/platform"
# A stand-in for `mise run host:paths` in platform's checkout: prints the file FAKE_HOST_PATHS names and exits FAKE_MISE_EXIT.
FAKE_MISE = """import os, sys
if sys.argv[1:] != ["run", "host:paths"] or os.getcwd() != os.environ["FAKE_PLATFORM"]:
    sys.exit(97)
sys.stdout.write(open(os.environ["FAKE_HOST_PATHS"]).read())
sys.stderr.write("platform says no\\n")
sys.exit(int(os.environ.get("FAKE_MISE_EXIT", "0")))
"""
ROOT_MOUNT = "22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/root rw\n"


class TrashScene(HomeScene):
    """A temporary home with a README, a platform checkout found by its origin, a stand-in `mise` and real git and gio."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
        super().__init__(root, monkeypatch, capsys)
        self.data = root / "data"
        self.host_paths = root / "host-paths.txt"
        self.mountinfo = root / "mountinfo"
        self.bin.mkdir()
        for tool in ("git", "gio"):
            found = shutil.which(tool)
            assert found, f"{tool} is not installed; the trash tests run the real one"
            (self.bin / tool).symlink_to(found)
        install_fake(self.bin, "mise", f"#!{sys.executable}\n{FAKE_MISE}")
        for name, value in {
            "PATH": str(self.bin), "HOME": str(self.home), "XDG_DATA_HOME": str(self.data), "CLAUDECODE": "1",
            "XDG_STATE_HOME": str(root / "state"), "FAKE_HOST_PATHS": str(self.host_paths), "GIO_USE_VFS": "local",
            "FAKE_PLATFORM": str(self.home / "git" / "platform"), "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Fixture", "GIT_AUTHOR_EMAIL": "fixture@example.invalid",
            "GIT_COMMITTER_NAME": "Fixture", "GIT_COMMITTER_EMAIL": "fixture@example.invalid",
        }.items():
            monkeypatch.setenv(name, value)
        monkeypatch.delenv("FAKE_MISE_EXIT", raising=False)
        self.mountinfo.write_text(ROOT_MOUNT)
        self.plant("README.md", README)
        self.plant("notes/today.txt")
        self.plant("now-placed/a.txt")
        self.platform = self.repository("git/platform", PLATFORM_SSH_ORIGIN)
        self.print_host_paths(root / "elsewhere" / "k3s")

    def git(self, directory: Path, *arguments: str) -> str:
        return subprocess.run(["git", "-C", str(directory), *arguments], capture_output=True, text=True, check=True).stdout

    def repository(self, relative: str, origin: str | None = None) -> Path:
        """A git repository with one commit, and the given origin URL when one is named."""
        directory = self.home / relative
        directory.mkdir(parents=True)
        self.git(directory, "init", "-q", "-b", "main")
        self.git(directory, "commit", "-q", "--allow-empty", "-m", "start")
        if origin:
            self.git(directory, "remote", "add", "origin", origin)
        return directory

    def pushed_clone(self, relative: str) -> Path:
        """A clone of a fresh upstream, every commit of which a remote-tracking ref reaches."""
        upstream = Path(tempfile.mkdtemp(prefix="upstream-", dir=self.root))
        self.git(upstream, "init", "-q", "-b", "main")
        self.git(upstream, "commit", "-q", "--allow-empty", "-m", "start")
        self.git(self.root, "clone", "-q", str(upstream), str(self.home / relative))
        return self.home / relative

    def print_host_paths(self, *paths: Path) -> None:
        self.host_paths.write_text("".join(f"{path}\n" for path in paths))

    def trash(self, *paths: Path | str) -> int:
        return trash_entries.main([str(path) for path in paths], mountinfo=self.mountinfo)

    @property
    def trashed(self) -> set[str]:
        files = self.data / "Trash" / "files"
        return {path.name for path in files.iterdir()} if files.is_dir() else set()

    @property
    def trash_infos(self) -> set[str]:
        return {path.name for path in (self.data / "Trash" / "info").iterdir()}


@pytest.fixture
def scene(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> TrashScene:
    return TrashScene(tmp_path, monkeypatch, capsys)


@pytest.fixture
def stale(scene: TrashScene) -> Path:
    """An unplaced entry of the home that every refusal test mixes in and that must stay in place."""
    return scene.plant("old-dir/data.bin").parent


def assert_refused(scene: TrashScene, status: int, reasons: list[str], kept: list[Path]) -> None:
    printed = scene.streams()
    assert status == 1, printed
    assert all(reason in printed for reason in reasons), printed
    assert all(path.exists() for path in kept)
    assert scene.trashed == set()


def refusal(path: Path | str, reason: str) -> str:
    return f"{path}: {reason}"


def test_listed_entries_of_the_home_of_git_and_of_kept_files_land_in_the_trash_with_their_info(scene: TrashScene):
    entries = [
        scene.plant("old-dir/data.bin").parent,
        scene.plant("git/loose/a.txt").parent,
        scene.plant("git/tmp/wanderer/a.txt").parent,
    ]

    status = scene.trash(*entries)

    printed = scene.streams()
    assert status == 0, printed
    assert not any(path.exists() for path in entries)
    assert scene.trashed == {"old-dir", "loose", "wanderer"}
    assert scene.trash_infos == {"old-dir.trashinfo", "loose.trashinfo", "wanderer.trashinfo"}
    assert all(f"moved: {path}" in printed for path in entries)
    assert trash_entries.RESTORE in printed
    assert printed.count(trash_entries.FREES_SPACE) == 1


@pytest.mark.parametrize("named", [
    "notes", "git/platform", "", "git", "old-dir/data.bin", "gone", "now-placed",
], ids=[
    "a-readme-place", "a-checkout", "the-home", "the-git-directory", "a-path-below-a-listed-entry", "a-missing-path",
    "a-path-only-the-kept-page-names",
])
def test_a_path_the_listing_does_not_name_refuses_the_whole_batch(scene: TrashScene, stale: Path, named: str):
    kept_page = scene.root / "state" / "pc-security" / "tidy.md"
    kept_page.parent.mkdir(parents=True)
    kept_page.write_text("### ~/now-placed\n\n- proposal: move to the Trash\n")
    path = scene.home / named

    status = scene.trash(stale, path)

    assert_refused(scene, status, [refusal(path, trash_entries.NOT_LISTED)], [stale])


def test_a_relative_path_refuses_the_whole_batch(scene: TrashScene, stale: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.chdir(scene.home)

    status = scene.trash(stale, "old-dir")

    assert_refused(scene, status, [refusal("old-dir", trash_entries.NOT_LISTED)], [stale])


def host_path_is_the_entry(scene: TrashScene, entry: Path) -> Path:
    return entry


def host_path_lies_in_the_entry(scene: TrashScene, entry: Path) -> Path:
    return entry / "inner" / "volume"


def entry_lies_under_the_host_path(scene: TrashScene, entry: Path) -> Path:
    return entry.parent


def entry_links_into_the_host_path(scene: TrashScene, entry: Path) -> Path:
    host_path = scene.root / "elsewhere" / "k3s"
    (host_path / "volume").mkdir(parents=True)
    shutil.rmtree(entry)
    entry.symlink_to(host_path / "volume")
    return host_path


def host_path_links_into_the_entry(scene: TrashScene, entry: Path) -> Path:
    link = scene.root / "outside-link"
    link.symlink_to(entry / "inner")
    return link


@pytest.mark.parametrize("arrange", [
    host_path_is_the_entry, host_path_lies_in_the_entry, entry_lies_under_the_host_path, entry_links_into_the_host_path,
    host_path_links_into_the_entry,
])
def test_an_entry_that_touches_a_host_path_refuses_the_whole_batch(
    scene: TrashScene, stale: Path, arrange: Callable[[TrashScene, Path], Path],
):
    entry = scene.plant("git/loose/inner/a.txt").parents[1]
    host_path = arrange(scene, entry)
    scene.print_host_paths(scene.root / "elsewhere" / "other", host_path)

    status = scene.trash(stale, entry)

    assert_refused(scene, status, [refusal(entry, trash_entries.TOUCHES_HOST_PATH.format(host_path=host_path))], [stale])


def no_platform_checkout(scene: TrashScene) -> str:
    scene.git(scene.platform, "remote", "remove", "origin")
    return trash_entries.NO_PLATFORM


def two_platform_checkouts(scene: TrashScene) -> str:
    scene.repository("git/platform-copy", PLATFORM_HTTPS_ORIGIN)
    return trash_entries.SEVERAL_PLATFORMS.format(checkouts="platform, platform-copy")


def mise_missing(scene: TrashScene) -> str:
    (scene.bin / "mise").unlink()
    return trash_entries.NO_MISE


def host_paths_fails(scene: TrashScene) -> str:
    scene.monkeypatch.setenv("FAKE_MISE_EXIT", "3")
    return trash_entries.HOST_PATHS_FAILED.format(status=3, detail="platform says no")


def host_paths_prints_a_relative_path(scene: TrashScene) -> str:
    scene.host_paths.write_text("var/lib/rancher\n")
    return trash_entries.HOST_PATHS_UNREADABLE


@pytest.mark.parametrize("arrange", [
    no_platform_checkout, two_platform_checkouts, mise_missing, host_paths_fails, host_paths_prints_a_relative_path,
])
def test_a_host_path_list_that_cannot_be_read_refuses_the_whole_batch_naming_its_cause(
    scene: TrashScene, stale: Path, arrange: Callable[[TrashScene], str],
):
    cause = arrange(scene)

    status = scene.trash(stale)

    assert_refused(scene, status, [cause], [stale])


@pytest.mark.parametrize(("planted", "entry"), [
    (".ssh/id_demo", ".ssh"),
    (".config/gh/hosts.yml", ".config"),
    ("browser-data/Default/Cookies", "browser-data"),
    ("apps/chat/profiles/Default/Local State", "apps"),
], ids=["is-a-key-store", "holds-a-key-store", "holds-a-profile-at-depth-two", "holds-a-profile-deeper"])
def test_an_entry_that_is_or_holds_a_key_store_or_a_browser_profile_refuses_the_whole_batch(
    scene: TrashScene, stale: Path, planted: str, entry: str,
):
    scene.plant(planted)

    status = scene.trash(stale, scene.home / entry)

    assert_refused(scene, status, [refusal(scene.home / entry, trash_entries.HOLDS_KEYS)], [stale])


def unpushed_nested_repository(scene: TrashScene) -> tuple[Path, Path]:
    return scene.home / "old-project", scene.repository("old-project/inner")


def unpushed_branch(scene: TrashScene) -> tuple[Path, Path]:
    clone = scene.pushed_clone("old-clone")
    scene.git(clone, "checkout", "-q", "-b", "feature")
    scene.git(clone, "commit", "-q", "--allow-empty", "-m", "local only")
    return clone, clone


def stash(scene: TrashScene) -> tuple[Path, Path]:
    clone = scene.pushed_clone("old-clone")
    (clone / "draft.txt").write_text("draft\n")
    scene.git(clone, "add", "draft.txt")
    scene.git(clone, "stash", "push", "-q")
    return clone, clone


@pytest.mark.parametrize("arrange", [unpushed_nested_repository, unpushed_branch, stash])
def test_an_entry_holding_a_commit_no_remote_tracking_ref_reaches_refuses_the_whole_batch(
    scene: TrashScene, stale: Path, arrange: Callable[[TrashScene], tuple[Path, Path]],
):
    entry, repository = arrange(scene)

    status = scene.trash(stale, entry)

    assert_refused(scene, status, [refusal(entry, trash_entries.UNPUSHED.format(repository=repository))], [stale])


def test_an_entry_holding_a_repository_git_cannot_read_refuses_the_whole_batch(scene: TrashScene, stale: Path):
    broken = scene.plant("broken/.git/HEAD", "not a ref\n").parents[1]

    status = scene.trash(stale, broken)

    assert_refused(scene, status, [refusal(broken, trash_entries.UNREADABLE_REPOSITORY.format(repository=broken))], [stale])


def test_a_repository_git_cannot_read_inside_a_pushed_clone_refuses_the_whole_batch(scene: TrashScene, stale: Path):
    clone = scene.pushed_clone("old-clone")
    broken = clone / "vendor" / "broken"
    (broken / ".git").mkdir(parents=True)
    (broken / ".git" / "HEAD").write_text("not a ref\n")

    status = scene.trash(stale, clone)

    assert_refused(scene, status, [refusal(clone, trash_entries.UNREADABLE_REPOSITORY.format(repository=broken))], [stale])


def test_a_pushed_clone_and_a_worktree_whose_git_directory_is_gone_are_moved(scene: TrashScene):
    clone = scene.pushed_clone("old-clone")
    orphan = scene.plant("old-worktree/.git", f"gitdir: {scene.root / 'gone' / 'worktrees' / 'old'}\n").parent

    status = scene.trash(clone, orphan)

    assert status == 0, scene.streams()
    assert scene.trashed == {"old-clone", "old-worktree"}


@pytest.fixture
def other_filesystem(scene: TrashScene) -> Iterator[Path]:
    directory = Path(tempfile.mkdtemp(dir="/dev/shm"))
    assert directory.stat().st_dev != scene.home.stat().st_dev, "the test needs /dev/shm on another filesystem than the home"
    yield directory
    shutil.rmtree(directory)


def test_a_home_trash_on_another_filesystem_refuses_the_whole_batch(
    scene: TrashScene, stale: Path, monkeypatch: pytest.MonkeyPatch, other_filesystem: Path,
):
    monkeypatch.setenv("XDG_DATA_HOME", str(other_filesystem))

    status = scene.trash(stale)

    assert_refused(scene, status, [refusal(stale, trash_entries.OTHER_FILESYSTEM)], [stale])
    assert not (other_filesystem / "Trash" / "files").exists()


def escaped_mount_line(mount_point: Path) -> str:
    return f"40 22 0:50 / {str(mount_point).replace(' ', chr(92) + '040')} rw - tmpfs tmpfs rw\n"


@pytest.mark.parametrize("mounted", ["", "inner"], ids=["is-a-mount-point", "holds-a-mount-point"])
def test_an_entry_that_is_or_holds_a_mount_point_refuses_the_whole_batch(scene: TrashScene, stale: Path, mounted: str):
    entry = scene.plant("old dir with spaces/inner/a.txt").parents[1]
    scene.mountinfo.write_text(ROOT_MOUNT + escaped_mount_line(Path(os.path.realpath(entry)) / mounted))

    status = scene.trash(stale, entry)

    assert_refused(scene, status, [refusal(entry, trash_entries.HOLDS_MOUNT)], [stale])


@pytest.fixture
def unreadable(scene: TrashScene) -> Iterator[Path]:
    directory = scene.plant("locked-dir/inner/a.txt").parent
    directory.chmod(0)
    yield directory
    directory.chmod(0o755)


def test_an_entry_with_a_subtree_it_cannot_read_refuses_the_whole_batch(scene: TrashScene, stale: Path, unreadable: Path):
    entry = unreadable.parent

    status = scene.trash(stale, entry)

    assert_refused(scene, status, [refusal(entry, trash_entries.UNREADABLE.format(path=unreadable))], [stale])


@pytest.fixture
def read_only_kept_files(scene: TrashScene) -> Iterator[Path]:
    wanderer = scene.plant("git/tmp/wanderer/a.txt").parent
    wanderer.parent.chmod(0o555)
    yield wanderer
    wanderer.parent.chmod(0o755)


def test_a_failed_move_stops_the_batch_and_reports_moved_and_not_moved(scene: TrashScene, read_only_kept_files: Path):
    first = scene.plant("old-dir/a.txt").parent
    third = scene.plant("later-dir/a.txt").parent

    status = scene.trash(first, read_only_kept_files, third)

    printed = scene.streams()
    assert status == 2, printed
    assert scene.trashed == {"old-dir"}
    assert read_only_kept_files.exists()
    assert third.exists()
    assert f"moved: {first}" in printed
    assert f"not moved: {read_only_kept_files}" in printed
    assert f"not moved: {third}" in printed


def test_a_missing_gio_moves_and_deletes_nothing(scene: TrashScene, stale: Path):
    (scene.bin / "gio").unlink()

    status = scene.trash(stale)

    printed = scene.streams()
    assert status == 2, printed
    assert (stale / "data.bin").exists()
    assert f"not moved: {stale}" in printed
    assert scene.trashed == set()


def test_a_run_outside_claude_code_moves_nothing(scene: TrashScene, stale: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("CLAUDECODE")

    status = scene.trash(stale)

    assert status == 2
    assert trash_entries.NOT_IN_CLAUDE_CODE in scene.streams()
    assert stale.exists()
    assert scene.trashed == set()


@pytest.mark.parametrize("missing", ["README.md", "mountinfo"], ids=["a-home-without-readme", "an-unreadable-mount-table"])
def test_a_batch_that_cannot_be_checked_moves_nothing(scene: TrashScene, stale: Path, missing: str):
    (scene.home / missing if missing == "README.md" else scene.mountinfo).unlink()

    status = scene.trash(stale)

    assert status == 2, scene.streams()
    assert stale.exists()
    assert scene.trashed == set()
