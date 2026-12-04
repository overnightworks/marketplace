#!/usr/bin/env python3
# A plugin's bin/ reaches the Bash PATH by bare name, but the path of the plugin root differs by host: the checkout
# in place, or a cache directory per version. A lane step names the lane printer by its git blob id, so this
# launcher finds that exact file in the plugin root, in a sibling version directory or in git's objects (which reach
# every worktree), and refuses before running anything when no file has that id.
"""Run the lane printer whose git blob id is the first argument, with the other arguments unchanged."""

from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

PRINTER_RELATIVE_PATH = Path("lane") / "printer.py"
BLOB_ID_PATTERN = re.compile(r"[0-9a-f]{40}")


def blob_id(content: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(content) + content, usedforsecurity=False).hexdigest()


def read_matching(path: Path, wanted_id: str) -> bytes | None:
    try:
        content = path.read_bytes()
    except OSError:
        return None
    return content if blob_id(content) == wanted_id else None


def read_from_git(root: Path, wanted_id: str) -> bytes | None:
    git = shutil.which("git")
    if git is None:
        return None
    completed = subprocess.run(  # noqa: S603 - git with a fixed command and a validated hexadecimal id
        [git, "-C", str(root), "cat-file", "blob", wanted_id],
        capture_output=True,
        check=False,
    )
    if completed.returncode != 0 or blob_id(completed.stdout) != wanted_id:
        return None
    return completed.stdout


def sibling_candidates(root: Path) -> list[Path]:
    own = root / PRINTER_RELATIVE_PATH
    return [path for path in sorted(root.parent.glob(f"*/{PRINTER_RELATIVE_PATH.as_posix()}")) if path != own]


def find_printer(wanted_id: str, root: Path) -> bytes | None:
    for path in (root / PRINTER_RELATIVE_PATH, *sibling_candidates(root)):
        content = read_matching(path, wanted_id)
        if content is not None:
            return content
    return read_from_git(root, wanted_id)


def main(arguments: list[str], root: Path) -> None:
    wanted_id = arguments[0] if arguments else ""
    if not BLOB_ID_PATTERN.fullmatch(wanted_id):
        raise SystemExit(f"atelier_relay: the first argument must be a 40-digit git blob id, got {wanted_id!r}")
    content = find_printer(wanted_id, root)
    if content is None:
        places = (root / PRINTER_RELATIVE_PATH, root.parent / "*" / PRINTER_RELATIVE_PATH, f"git objects reached from {root}")
        raise SystemExit(f"atelier_relay: no lane printer with blob id {wanted_id}; looked in {', '.join(map(str, places))}")
    sys.argv = [str(root / PRINTER_RELATIVE_PATH), *arguments[1:]]
    exec(compile(content, str(PRINTER_RELATIVE_PATH), "exec"), {"__name__": "__main__"})  # noqa: S102 - the content's blob id was just checked


if __name__ == "__main__":
    main(sys.argv[1:], Path(__file__).resolve().parent.parent)
