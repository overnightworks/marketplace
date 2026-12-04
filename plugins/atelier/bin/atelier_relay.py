#!/usr/bin/env python3
# A plugin's bin/ reaches the Bash PATH by bare name, but the path of the plugin root differs by host: the checkout
# in place, or a cache directory per version. A lane step names the lane printer by its git blob id, so this
# launcher finds that exact file in the plugin root, in a sibling version directory or in git's objects (which reach
# every worktree), and refuses before running anything when no file has that id.
"""Run the lane printer whose git blob id is the first argument, with the other arguments unchanged."""

from __future__ import annotations

import hashlib
import os
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

PRINTER_RELATIVE_PATH = Path("lane") / "printer.py"
BLOB_ID_PATTERN = re.compile(r"[0-9a-f]{40}")


def blob_id(content: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(content) + content, usedforsecurity=False).hexdigest()


def matching_path(path: Path, wanted_id: str) -> Path | None:
    try:
        content = path.read_bytes()
    except OSError:
        return None
    return path if blob_id(content) == wanted_id else None


class GitLookupFailed(Exception):
    """Git held no printer with the wanted id; the message says where git looked and why it found nothing."""


def read_from_git(root: Path, wanted_id: str) -> bytes:
    git = shutil.which("git")
    if git is None:
        raise GitLookupFailed("no git objects: git is not on the PATH")
    completed = subprocess.run(  # noqa: S603 - git with a fixed command and a validated hexadecimal id
        [git, "-C", str(root), "cat-file", "blob", wanted_id],
        capture_output=True,
        check=False,
        env={**os.environ, "LC_ALL": "C"},  # the stderr wording tells a missing repository from a missing blob
    )
    if completed.returncode == 0 and blob_id(completed.stdout) == wanted_id:
        return completed.stdout
    if b"not a git repository" in completed.stderr:
        raise GitLookupFailed(f"no git objects: {root} is not in a git repository")
    raise GitLookupFailed(f"git objects of the repository containing {root}: no blob with that id")


def sibling_candidates(root: Path) -> list[Path]:
    own = root / PRINTER_RELATIVE_PATH
    return [path for path in sorted(root.parent.glob(f"*/{PRINTER_RELATIVE_PATH.as_posix()}")) if path != own]


def find_printer(wanted_id: str, root: Path, scratch: Path) -> Path:
    for path in (root / PRINTER_RELATIVE_PATH, *sibling_candidates(root)):
        found = matching_path(path, wanted_id)
        if found is not None:
            return found
    extracted = scratch / PRINTER_RELATIVE_PATH.name
    extracted.write_bytes(read_from_git(root, wanted_id))
    return extracted


def main(arguments: list[str], root: Path) -> None:
    wanted_id = arguments[0] if arguments else ""
    if not BLOB_ID_PATTERN.fullmatch(wanted_id):
        raise SystemExit(f"atelier_relay: the first argument must be a 40-digit git blob id, got {wanted_id!r}")
    with tempfile.TemporaryDirectory() as scratch:
        try:
            printer = find_printer(wanted_id, root, Path(scratch))
        except GitLookupFailed as missing:
            places = (root / PRINTER_RELATIVE_PATH, root.parent / "*" / PRINTER_RELATIVE_PATH, missing)
            raise SystemExit(f"atelier_relay: no lane printer with blob id {wanted_id}; looked in {', '.join(map(str, places))}") from None
        saved_arguments = sys.argv
        sys.argv = [str(printer), *arguments[1:]]
        try:
            runpy.run_path(str(printer), run_name="__main__")
        finally:
            sys.argv = saved_arguments


if __name__ == "__main__":
    main(sys.argv[1:], Path(__file__).resolve().parent.parent)
