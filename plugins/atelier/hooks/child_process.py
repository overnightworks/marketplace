"""The one starter of processes for every Python program of the plugin and of `scripts/`,
except the launcher and the printer, which run standalone."""

from __future__ import annotations

import contextlib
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
    """Run a program with text output, in a process group of its own."""
    pipe = subprocess.PIPE if capture else None
    completed = _run_in_own_group(
        argv, None, timeout, stdout=pipe, stderr=pipe, stdin=stdin, text=True, errors="replace", cwd=cwd, env=env
    )
    if check and completed.returncode:
        raise subprocess.CalledProcessError(completed.returncode, completed.args, completed.stdout, completed.stderr)
    return completed


def run_bytes(
    argv: Sequence[str],
    handed: bytes,
    *,
    cwd: Path | None = None,
    timeout: float | None = None,
    env: Mapping[str, str] | None = None,
) -> subprocess.CompletedProcess[bytes]:
    """Run a program that is handed bytes on stdin and answers in bytes, in a process group of its own."""
    pipe = subprocess.PIPE
    return _run_in_own_group(argv, handed, timeout, stdin=pipe, stdout=pipe, stderr=pipe, cwd=cwd, env=env)


def _run_in_own_group(argv: Sequence[str], handed: bytes | None, timeout: float | None, **popen_options) -> subprocess.CompletedProcess:
    """The operator's PATH decides which executable the first word names.

    The program leads its own process group, so a timeout kills it and every process it started, and reaps them.
    """
    resolved = [shutil.which(argv[0]) or argv[0], *argv[1:]]
    with subprocess.Popen(resolved, start_new_session=True, **popen_options) as process:  # noqa: S603 - the program runs without a shell and its executable comes from the operator's PATH
        try:
            stdout, stderr = process.communicate(handed, timeout=timeout)
        except BaseException:
            with contextlib.suppress(ProcessLookupError):  # the group is already gone when the program was reaped
                os.killpg(process.pid, signal.SIGKILL)
            process.communicate()
            raise
    return subprocess.CompletedProcess(resolved, process.returncode, stdout, stderr)
