from __future__ import annotations

from pathlib import Path

import pytest
from hook_fixtures import HookMachine


@pytest.fixture
def machine(request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> HookMachine:
    """The `Machine` class of the requesting test module, arranged in a temporary home."""
    return request.module.Machine(tmp_path, monkeypatch, capsys)
