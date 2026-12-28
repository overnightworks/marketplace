from __future__ import annotations

import os
import signal
from pathlib import Path

import pytest
from hook_fixtures import HookMachine, is_running


@pytest.fixture
def machine(request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> HookMachine:
    """The `Machine` class of the requesting test module, arranged in a temporary home."""
    return request.module.Machine(tmp_path, monkeypatch, capsys)


@pytest.fixture
def real_machine(tmp_path: Path) -> dict[str, str]:
    """An environment with the system setpriv and timeout and a load that leaves room."""
    (tmp_path / "loadavg").write_text("0.00 0.00 0.00 1/100 1\n")
    return {
        "PATH": os.environ["PATH"],
        "PROBE_RUN_LOADAVG_FILE": str(tmp_path / "loadavg"),
        "PROBE_RUN_POLL_SECONDS": "1",
    }


@pytest.fixture
def child_marker(tmp_path: Path):
    """Where a fake records its child's pid; a child still running after the test is killed."""
    marker = tmp_path / "child.pid"
    yield marker
    if marker.exists() and is_running(pid := int(marker.read_text())):
        os.kill(pid, signal.SIGKILL)
