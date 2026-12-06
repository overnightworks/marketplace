"""The one place the hooks, the session-restart skill and the repository scripts start a child process."""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
from collections.abc import Mapping, Sequence
from pathlib import Path


def run(
    argv: Sequence[str],
    *,
    capture: bool = True,
    check: bool = False,
    cwd: Path | None = None,
    timeout: float | None = None,
    env: Mapping[str, str] | None = None,
    stdin: int | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run a program with text output; the operator's PATH decides which executable the first word names.

    The program leads its own process group, so a timeout kills it and every process it started, and reaps them.
    """
    resolved = [shutil.which(argv[0]) or argv[0], *argv[1:]]
    pipe = subprocess.PIPE if capture else None
    with subprocess.Popen(  # noqa: S603 - the program runs without a shell and its executable comes from the operator's PATH
        resolved, stdout=pipe, stderr=pipe, stdin=stdin, text=True, errors="replace", cwd=cwd, env=env, start_new_session=True
    ) as process:
        try:
            stdout, stderr = process.communicate(timeout=timeout)
        except BaseException:
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate()
            raise
    if check and process.returncode:
        raise subprocess.CalledProcessError(process.returncode, resolved, stdout, stderr)
    return subprocess.CompletedProcess(resolved, process.returncode, stdout, stderr)
