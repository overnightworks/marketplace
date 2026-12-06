from __future__ import annotations

import runpy
import subprocess
import sys
from pathlib import Path

import pytest

from script_under_test import REPOSITORY_ROOT, load_script


BIN_DIRECTORY = REPOSITORY_ROOT / "plugins" / "atelier" / "bin"
atelier_relay = load_script("atelier_relay", BIN_DIRECTORY)

UNKNOWN_ID = "0" * 40
OTHER_SOURCE = b"raise SystemExit('the wrong printer ran')\n"


def printer_source(label: str) -> bytes:
    return f"import sys, pathlib\npathlib.Path(sys.argv[1]).write_text('{label} ' + ' '.join(sys.argv[2:]) + ' ' + __name__)\n".encode()


def install_printer(root: Path, source: bytes) -> Path:
    path = root / "lane" / "printer.py"
    path.parent.mkdir(parents=True)
    path.write_bytes(source)
    return path


def git_blob_id(path: Path) -> str:
    return subprocess.run(["git", "hash-object", str(path)], capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def versions(tmp_path: Path) -> Path:
    return tmp_path / "versions"


@pytest.fixture
def output(tmp_path: Path) -> Path:
    return tmp_path / "output.txt"


def test_runs_the_printer_of_its_own_root_with_the_other_arguments_unchanged(versions: Path, output: Path) -> None:
    source = printer_source("own")
    wanted = git_blob_id(install_printer(versions / "2.0", source))

    atelier_relay.main([wanted, str(output), "step", "nonce"], versions / "2.0")

    assert output.read_text() == "own step nonce __main__"


def test_falls_through_a_printer_path_it_cannot_read_to_a_sibling_version(versions: Path, output: Path) -> None:
    (versions / "2.0" / "lane" / "printer.py").mkdir(parents=True)
    wanted = git_blob_id(install_printer(versions / "1.0", printer_source("sibling")))

    atelier_relay.main([wanted, str(output)], versions / "2.0")

    assert output.read_text().startswith("sibling")


def test_falls_through_a_blob_id_mismatch_in_its_own_root_to_a_sibling_version(versions: Path, output: Path) -> None:
    install_printer(versions / "2.0", OTHER_SOURCE)
    wanted = git_blob_id(install_printer(versions / "1.0", printer_source("sibling")))

    atelier_relay.main([wanted, str(output)], versions / "2.0")

    assert output.read_text().startswith("sibling")


def test_reads_the_printer_from_git_objects_when_no_directory_holds_it(versions: Path, output: Path, tmp_path: Path) -> None:
    root = versions / "2.0"
    install_printer(root, OTHER_SOURCE)
    subprocess.run(["git", "init", "--quiet", str(root)], check=True)
    stored = tmp_path / "stored.py"
    stored.write_bytes(printer_source("git"))
    wanted = subprocess.run(["git", "-C", str(root), "hash-object", "-w", str(stored)], capture_output=True, text=True, check=True).stdout.strip()

    atelier_relay.main([wanted, str(output)], root)

    assert output.read_text().startswith("git")


def test_runs_the_printer_as_a_script_with_its_file_set(versions: Path, output: Path) -> None:
    source = b"import sys, pathlib\npathlib.Path(sys.argv[1]).write_text(__file__)\n"
    wanted = git_blob_id(install_printer(versions / "2.0", source))

    atelier_relay.main([wanted, str(output)], versions / "2.0")

    assert Path(output.read_text()).read_bytes() == source


def test_leaves_sys_argv_as_it_found_it(versions: Path, output: Path) -> None:
    wanted = git_blob_id(install_printer(versions / "2.0", printer_source("own")))
    before = list(sys.argv)

    atelier_relay.main([wanted, str(output)], versions / "2.0")

    assert sys.argv == before


def test_refuses_naming_the_id_and_the_places_when_nothing_matches(versions: Path, output: Path) -> None:
    install_printer(versions / "2.0", OTHER_SOURCE)

    with pytest.raises(SystemExit) as refusal:
        atelier_relay.main([UNKNOWN_ID, str(output)], versions / "2.0")

    message = str(refusal.value)
    assert UNKNOWN_ID in message
    assert "git objects" in message
    assert not output.exists()


REFUSAL_REASONS = {
    "no-git": "git is not on the PATH",
    "no-repository": "is not in a git repository",
    "unknown-blob": "no blob with that id",
}


@pytest.mark.parametrize("setup", REFUSAL_REASONS)
def test_refuses_telling_why_git_found_nothing(setup: str, versions: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = versions / "2.0"
    install_printer(root, OTHER_SOURCE)
    if setup == "no-git":
        monkeypatch.setenv("PATH", "")
    if setup == "unknown-blob":
        subprocess.run(["git", "init", "--quiet", str(root)], check=True)

    with pytest.raises(SystemExit) as refusal:
        atelier_relay.main([UNKNOWN_ID], root)

    message = str(refusal.value)
    assert UNKNOWN_ID in message
    assert [key for key, reason in REFUSAL_REASONS.items() if reason in message] == [setup]


@pytest.mark.parametrize("arguments", [[], ["--upload-pack=x"], ["ABC"]], ids=["no-argument", "option-shaped", "short-id"])
def test_refuses_a_first_argument_that_is_no_blob_id(arguments: list[str], versions: Path) -> None:
    with pytest.raises(SystemExit, match="40-digit"):
        atelier_relay.main(arguments, versions / "2.0")


def test_the_script_run_as_main_refuses_an_unknown_id(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["atelier_relay.py", UNKNOWN_ID])

    with pytest.raises(SystemExit, match=UNKNOWN_ID):
        runpy.run_path(str(BIN_DIRECTORY / "atelier_relay.py"), run_name="__main__")
