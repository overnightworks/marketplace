#!/usr/bin/env python3
"""The reference gate: every reference to a contract section or sentence must still resolve.

A reference is `(<file>, <target>)`: the file is a Markdown file of `docs/contract/` or the
root `AGENTS.md`, spelled with or without backticks (a contract file also with or without
`docs/contract/`), and the target is a section name, plain or in double quotes, or
`sections "A" and "B"`. It resolves when the contract file has a heading of that name or a
paragraph whose bold lead starts with it. A quote in single or double quotes right after the
reference, as in `(CONTRACT.md`, a comma, a section name and then `('a sentence')`, resolves when
the contract file holds it verbatim, line breaks and Markdown emphasis ignored. A target that
names another file is no reference.

The accepted forms are the patterns in TARGET_FORMS and QUOTE_FORM, so a new form is an
addition there. Known gap: a form they do not match is not checked, so a reference spelled in
prose, a bare section name with no contract file beside it, a plain target that starts in lower
case, a second or later target of a list that is not `sections "A" and "B"`, or a quote that does
not follow its reference directly passes unseen.

Usage: check_references.py [CHECKOUT]. A bare file name means the scanned checkout's root file
of that name; in this repository a bare contract file name also resolves against
`docs/contract/`. CHECKOUT (default: this repository) names a directory of the checkout whose
tracked text files to scan. A scan that finds no reference fails.
"""
# ruff: noqa: T201 - the reference gate reports its findings

from __future__ import annotations

import argparse
import re
import sys
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "atelier" / "hooks"))
import child_process

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
CONTRACT_DIRECTORY = "docs/contract"
CONTRACT_FILE = "CONTRACT.md"
ROOT_GUIDE = "AGENTS.md"


# Each form captures the whole target text as `target`; the first matching form wins.
QUOTED = r'"[^"]+"'
TARGET_FORMS = (
    re.compile(rf"sections\s+(?P<target>{QUOTED}(?:\s*(?:,|and)\s*{QUOTED})*)"),
    re.compile(r"\"(?P<target>[^\"]+)\""),
    re.compile(r"(?P<target>[A-Z][^(),\"]*)"),
)
QUOTE_FORM = re.compile(r"\s*\(\s*(?P<mark>['\"])(?P<quote>.+?)(?P=mark)\s*\)", re.DOTALL)
QUOTED_NAME = re.compile(r"\"([^\"]+)\"")
FILE_NAME = re.compile(r"\.[a-z]{2,4}\b")
HEADING = re.compile(r"^#+[ \t]+(?P<name>\S.*)$", re.MULTILINE)
BOLD_LEAD = re.compile(r"^(?:[-*]\s+|\d+\.\s+)?\*\*(?P<name>.+?)\*\*", re.MULTILINE)
EMPHASIS = re.compile(r"[*_`]")


@dataclass(frozen=True)
class Reference:
    line: int
    file: str
    explicit: bool
    targets: tuple[str, ...]
    quote: str | None


@dataclass(frozen=True)
class Section:
    headings: frozenset[str]
    leads: tuple[str, ...]
    text: str


@dataclass(frozen=True)
class Check:
    references: int
    problems: list[str]


def reference_opening(names: Iterable[str]) -> re.Pattern[str]:
    files = "|".join(map(re.escape, sorted(names)))
    explicit = rf"{re.escape(CONTRACT_DIRECTORY)}/(?P<explicit_file>{files}|[A-Z][A-Z0-9_-]*\.md)"
    return re.compile(rf"\(\s*`?(?:(?P<explicit>{explicit})|(?P<file>{files}))`?\s*[,:]\s*")


def squeeze(text: str) -> str:
    return " ".join(EMPHASIS.sub("", text).split())


def parse_section(contract_text: str) -> Section:
    return Section(
        headings=frozenset(squeeze(match["name"]) for match in HEADING.finditer(contract_text)),
        leads=tuple(squeeze(match["name"]) for match in BOLD_LEAD.finditer(contract_text)),
        text=squeeze(contract_text),
    )


def parse_targets(text: str) -> tuple[tuple[str, ...], int] | None:
    for form in TARGET_FORMS:
        match = form.match(text)
        if match:
            target = match["target"]
            names = [squeeze(name) for name in QUOTED_NAME.findall(target) or [target]]
            return None if any(FILE_NAME.search(name) for name in names) else (tuple(names), match.end())
    return None


def find_references(text: str, contract_names: Iterable[str]) -> list[Reference]:
    references: list[Reference] = []
    for opening in reference_opening(contract_names).finditer(text):
        rest = text[opening.end() :]
        parsed = parse_targets(rest)
        if parsed is None:
            continue
        targets, form_end = parsed
        quote = QUOTE_FORM.match(rest, form_end)
        references.append(
            Reference(
                line=text.count("\n", 0, opening.start()) + 1,
                file=opening["explicit_file"] or opening["file"],
                explicit=opening["explicit"] is not None,
                targets=targets,
                quote=squeeze(quote["quote"]) if quote else None,
            )
        )
    return references


def resolve(reference: Reference, contract: dict[str, Section], local: dict[str, Section]) -> list[str]:
    section = (contract if reference.explicit else local).get(reference.file)
    if section is None:
        side = f"{CONTRACT_DIRECTORY}/" if reference.explicit else "the checkout's root"
        return [f"{reference.file} is not in {side}"]
    problems = [
        f"{reference.file} has no section '{target}'"
        for target in reference.targets
        if target not in section.headings and not any(lead.startswith(target) for lead in section.leads)
    ]
    if reference.quote is not None and reference.quote not in section.text:
        problems.append(f"{reference.file} does not hold the quote '{reference.quote}'")
    return problems


def check_text(path: str, text: str, contract: dict[str, Section], local: dict[str, Section]) -> Check:
    references = find_references(text, [*contract, ROOT_GUIDE])
    problems = [
        f"{path}:{reference.line}: {problem}"
        for reference in references
        for problem in resolve(reference, contract, local)
    ]
    return Check(len(references), problems)


def load_sections(paths: Iterable[Path]) -> dict[str, Section]:
    return {path.name: parse_section(path.read_text(encoding="utf-8")) for path in paths}


def git_output(directory: Path, *arguments: str) -> str:
    return child_process.run(["git", *arguments], cwd=directory, check=True).stdout


def repository_root(directory: Path) -> Path:
    return Path(git_output(directory, "rev-parse", "--show-toplevel").strip())


def tracked_text_files(checkout: Path) -> list[Path]:
    return [checkout / name for name in git_output(checkout, "ls-files", "-z").split("\0") if name]


def check_checkout(checkout: Path, contract_root: Path = REPOSITORY_ROOT) -> Check:
    contract_directory = contract_root / CONTRACT_DIRECTORY
    contract = load_sections(sorted(contract_directory.glob("*.md")))
    if CONTRACT_FILE not in contract:
        raise FileNotFoundError(f"{contract_directory} holds no {CONTRACT_FILE}")
    local_paths = [checkout / name for name in (*contract, ROOT_GUIDE) if (checkout / name).is_file()]
    local = load_sections(local_paths)
    if checkout.resolve() == contract_root.resolve():
        local = {**contract, **local}
    checks: list[Check] = []
    for path in tracked_text_files(checkout):
        try:
            text = path.read_text(encoding="utf-8")
        except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
            continue
        checks.append(check_text(str(path.relative_to(checkout)), text, contract, local))
    return Check(
        sum(check.references for check in checks), [problem for check in checks for problem in check.problems]
    )


def parse_args(arguments: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Fail on a reference to the contract that no longer resolves.")
    parser.add_argument(
        "checkout",
        nargs="?",
        type=Path,
        metavar="CHECKOUT",
        help="A directory of the checkout to scan; this repository when left out.",
    )
    return parser.parse_args(arguments)


def main(arguments: list[str]) -> int:
    named = parse_args(arguments).checkout
    checkout = REPOSITORY_ROOT if named is None else repository_root(named)
    check = check_checkout(checkout)
    if check.problems:
        print("\n".join(check.problems), file=sys.stderr)
        return 1
    if not check.references:
        print(f"reference check found 0 references: {checkout}", file=sys.stderr)
        return 1
    print(f"reference check passed: {check.references} references in {checkout}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
