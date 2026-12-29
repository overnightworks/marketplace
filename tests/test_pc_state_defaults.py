from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import pytest

from quality_fixtures import HomeScene
from script_under_test import REPOSITORY_ROOT, load_script


SCRIPTS = REPOSITORY_ROOT / "plugins" / "atelier" / "skills"
scan_home = load_script("scan_home", SCRIPTS / "pc-security" / "scripts")
tidy_home = load_script("tidy_home", SCRIPTS / "pc-tidy" / "scripts")


@pytest.fixture
def scene(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> HomeScene:
    scene = HomeScene(tmp_path, monkeypatch, capsys)
    scene.install_fake()
    scene.plant("README.md", "| Ordner | Inhalt |\n|---|---|\n| `notes` | writing |\n")
    return scene


@pytest.mark.parametrize(
    ("main", "page_file"),
    [(scan_home.main, scan_home.PAGE_FILE), (tidy_home.main, scan_home.TIDY_PAGE_FILE)],
    ids=["pc-security scan", "pc-tidy list"],
)
def test_the_state_and_the_home_default_to_the_users_own(
    scene: HomeScene, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, main: Callable[[list[str]], int], page_file: str,
):
    monkeypatch.setenv("HOME", str(scene.home))
    monkeypatch.setenv("XDG_STATE_HOME", str(tmp_path / "xdg"))
    assert main([]) == 0
    assert (tmp_path / "xdg" / "pc-security" / page_file).is_file()
    monkeypatch.delenv("XDG_STATE_HOME")
    assert main([]) == 0
    assert (scene.home / ".local" / "state" / "pc-security" / page_file).is_file()
