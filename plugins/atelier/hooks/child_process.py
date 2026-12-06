"""The one place the hooks, the session-restart skill and the repository scripts start a child process."""

from __future__ import annotations

import shutil
import subprocess
from collections.abc import Sequence
from pathlib import Path


def run(
    argv: Sequence[str], *, capture: bool = True, check: bool = False, cwd: Path | None = None, timeout: float | None = None
) -> subprocess.CompletedProcess[str]:
    """Run a program with text output; the operator's PATH decides which executable the first word names."""
    resolved = [shutil.which(argv[0]) or argv[0], *argv[1:]]
    return subprocess.run(resolved, capture_output=capture, text=True, check=check, cwd=cwd, timeout=timeout)  # noqa: S603 - the program runs without a shell and its executable comes from the operator's PATH
