from __future__ import annotations

import subprocess
from pathlib import Path
from typing import TYPE_CHECKING

import pytest

from script_under_test import load_script

if TYPE_CHECKING:
    from check_references import Section


check_references = load_script("check_references")

CONTRACT = """# Global contract

## How to work

- **Rulings bind, but not on faith.** Ruled sentences, specs and item
  bodies bind. Cases of one shape are *data* in the one owner.

## Code
"""
HEAD_CONTRACT = "## Lanes\n\n## Landing\n"


@pytest.fixture
def contract() -> dict[str, Section]:
    return {
        "CONTRACT.md": check_references.parse_section(CONTRACT),
        "HEAD.md": check_references.parse_section(HEAD_CONTRACT),
    }


def problems_in(text: str, contract: dict[str, Section]) -> list[str]:
    return check_references.check_text("doc.md", text, contract, contract).problems


@pytest.mark.parametrize(
    "reference",
    [
        pytest.param('`docs/contract/CONTRACT.md`, "How to work"', id="backticked-file-with-directory-and-quoted-heading"),
        pytest.param("docs/contract/HEAD.md, Lanes", id="plain-file-with-directory-and-plain-heading"),
        pytest.param("`CONTRACT.md`, Rulings bind", id="bare-file-and-bold-lead-prefix"),
        pytest.param("`HEAD.md`: \"Lanes\", Trace before the claim", id="colon-separator-checks-the-first-quoted-target"),
        pytest.param('`docs/contract/HEAD.md`, sections "Lanes" and "Landing"', id="sections-list-of-two-quoted-names"),
        pytest.param("`docs/contract/HEAD.md`, sections\n  \"Lanes\" and \"Landing\"", id="reference-wrapped-over-a-line-break"),
        pytest.param("`CONTRACT.md`, `README.md`", id="target-naming-another-file-is-no-reference"),
        pytest.param("CONTRACT.md, for every agent", id="lower-case-description-is-no-reference"),
        pytest.param("`CONTRACT.md`, Code ('Cases of one shape are data in the one owner')", id="quote-ignoring-emphasis"),
        pytest.param('`CONTRACT.md`, Code ("Ruled sentences, specs and item\n bodies bind")', id="quote-ignoring-line-breaks"),
    ],
)
def test_resolving_reference_forms_raise_no_problem(reference: str, contract: dict[str, Section]) -> None:
    assert problems_in(f"See ({reference}) here.", contract) == []


@pytest.mark.parametrize(
    ("reference", "reason"),
    [
        pytest.param('`docs/contract/CONTRACT.md`, "Missing part"', "has no section 'Missing part'", id="broken-quoted-heading"),
        pytest.param("HEAD.md, Landing zone", "has no section 'Landing zone'", id="broken-plain-heading"),
        pytest.param('HEAD.md, sections "Lanes" and "Gone"', "has no section 'Gone'", id="one-broken-name-in-a-sections-list"),
        pytest.param("docs/contract/OPERATORS.md, Anything", "OPERATORS.md is not in docs/contract/", id="explicit-contract-file-that-does-not-exist"),
        pytest.param("`CONTRACT.md`, Code ('A sentence nobody wrote')", "does not hold the quote 'A sentence nobody wrote'", id="misquoted-sentence"),
    ],
)
def test_broken_references_name_their_line_and_reason(reference: str, reason: str, contract: dict[str, Section]) -> None:
    found = problems_in(f"line one\nSee ({reference}).", contract)
    assert len(found) == 1
    assert found[0].startswith("doc.md:2: ")
    assert reason in found[0]


def test_bare_contract_file_missing_from_the_checkout_is_reported(contract: dict[str, Section]) -> None:
    local = {"CONTRACT.md": contract["CONTRACT.md"]}
    assert check_references.check_text("doc.md", "(" + "HEAD.md, Lanes)", contract, local).problems == [
        "doc.md:1: HEAD.md is not in the checkout's root"
    ]


def test_bare_reference_in_another_checkout_resolves_against_its_own_file(contract: dict[str, Section]) -> None:
    local = {"AGENTS.md": check_references.parse_section("## Rules\n")}
    text = "(" + "AGENTS.md, Rules) and (" + "docs/contract/CONTRACT.md, Rules)"
    assert check_references.check_text("doc.md", text, contract, local).problems == [
        "doc.md:1: CONTRACT.md has no section 'Rules'"
    ]


def git_checkout(root: Path, files: dict[str, str]) -> Path:
    for name, text in files.items():
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text(text, encoding="utf-8")
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    subprocess.run(["git", "-C", str(root), "add", "."], check=True)
    return root


@pytest.mark.parametrize("file_name", ["EXTRA.md", "Extra.md", "extra-rules.md"], ids=["upper-case-name", "mixed-case-name", "lower-case-name"])
def test_a_markdown_file_added_to_the_contract_directory_is_checked_against(tmp_path: Path, file_name: str) -> None:
    contract_root = git_checkout(
        tmp_path / "contract", {"docs/contract/CONTRACT.md": CONTRACT, f"docs/contract/{file_name}": "## Extra\n"}
    )
    checkout = git_checkout(tmp_path / "checkout", {"README.md": f"(docs/contract/{file_name}, Missing)\n"})

    assert check_references.check_checkout(checkout, contract_root).problems == [
        f"README.md:1: {file_name} has no section 'Missing'"
    ]


def test_checkout_scan_ignores_root_markdown_that_is_no_contract_file_and_not_text(tmp_path: Path) -> None:
    contract_root = git_checkout(tmp_path / "contract", {"docs/contract/CONTRACT.md": CONTRACT})
    checkout = git_checkout(tmp_path / "checkout", {"README.md": "ok\n"})
    (checkout / "NOTES.md").write_bytes(b"\xff\xfe")

    assert check_references.check_checkout(checkout, contract_root).problems == []


def test_a_contract_directory_without_the_contract_file_fails_loud(tmp_path: Path) -> None:
    contract_root = git_checkout(tmp_path / "contract", {"docs/contract/HEAD.md": "## Code\n"})
    checkout = git_checkout(tmp_path / "checkout", {"README.md": "ok\n"})

    with pytest.raises(FileNotFoundError, match="CONTRACT.md"):
        check_references.check_checkout(checkout, contract_root)


def test_the_contract_checkout_checks_its_bare_contract_references_against_its_contract_directory(tmp_path: Path) -> None:
    checkout = git_checkout(
        tmp_path / "contract",
        {"docs/contract/CONTRACT.md": CONTRACT, "README.md": "(" + "CONTRACT.md, Code) and (" + "CONTRACT.md, Gone)\n"},
    )

    assert check_references.check_checkout(checkout, checkout).problems == ["README.md:1: CONTRACT.md has no section 'Gone'"]


def test_a_bare_agents_reference_means_the_scanned_checkouts_root_file_in_the_contract_checkout_too(tmp_path: Path) -> None:
    checkout = git_checkout(
        tmp_path / "contract",
        {
            "docs/contract/CONTRACT.md": CONTRACT,
            "AGENTS.md": "## Commands\n",
            "README.md": "(" + "AGENTS.md, Commands) and (" + "AGENTS.md, Code)\n",
        },
    )

    assert check_references.check_checkout(checkout, checkout).problems == ["README.md:1: AGENTS.md has no section 'Code'"]


def test_checkout_with_broken_heading_reference_fails_and_a_sound_one_passes(tmp_path: Path) -> None:
    contract_root = git_checkout(tmp_path / "contract", {"docs/contract/CONTRACT.md": CONTRACT})
    sound = git_checkout(tmp_path / "sound", {"README.md": "(" + "docs/contract/CONTRACT.md, Code)\n"})
    broken = git_checkout(tmp_path / "broken", {"README.md": "ok\n(" + "docs/contract/CONTRACT.md, Gone)\n"})

    assert check_references.check_checkout(sound, contract_root).problems == []
    assert check_references.check_checkout(broken, contract_root).problems == [
        "README.md:2: CONTRACT.md has no section 'Gone'"
    ]


def test_checkout_scan_skips_tracked_files_it_cannot_read_as_text(tmp_path: Path) -> None:
    contract_root = git_checkout(tmp_path / "contract", {"docs/contract/CONTRACT.md": CONTRACT})
    checkout = git_checkout(tmp_path / "checkout", {"README.md": "ok\n", "gone.md": "x\n"})
    (checkout / "image.bin").write_bytes(b"\xff\xfe\x00")
    subprocess.run(["git", "-C", str(checkout), "add", "image.bin"], check=True)
    (checkout / "gone.md").unlink()

    assert check_references.check_checkout(checkout, contract_root).problems == []


def test_main_exits_one_on_a_problem_and_zero_on_a_clean_checkout(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    broken = git_checkout(tmp_path / "broken", {"README.md": "(" + "docs/contract/CONTRACT.md, Gone)\n"})
    clean = git_checkout(tmp_path / "clean", {"README.md": "(" + "docs/contract/CONTRACT.md, Code)\n"})

    assert check_references.main([str(broken)]) == 1
    assert "README.md:1" in capsys.readouterr().err
    assert check_references.main([str(clean)]) == 0
    assert capsys.readouterr().out == f"reference check passed: 1 references in {clean}\n"


def test_main_refuses_a_checkout_that_holds_no_reference(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    empty = git_checkout(tmp_path / "empty", {"README.md": "nothing\n"})

    assert check_references.main([str(empty)]) == 1
    assert "0 references" in capsys.readouterr().err


@pytest.mark.parametrize("flag", ["-h", "--help"])
def test_main_prints_its_usage_for_help(flag: str, capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as excinfo:
        check_references.main([flag])

    assert excinfo.value.code == 0
    assert "usage:" in capsys.readouterr().out


def test_main_scans_the_whole_checkout_from_a_directory_inside_it(tmp_path: Path) -> None:
    checkout = git_checkout(tmp_path / "broken", {"README.md": "(" + "docs/contract/CONTRACT.md, Gone)\n", "docs/note.md": "ok\n"})

    assert check_references.main([str(checkout / "docs")]) == 1
