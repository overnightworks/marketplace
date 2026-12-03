from __future__ import annotations

from pathlib import Path

import pytest


@pytest.fixture
def machine(request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]):
    """The `Machine` class of the requesting test module, arranged in a temporary home."""
    return request.module.Machine(tmp_path, monkeypatch, capsys)
