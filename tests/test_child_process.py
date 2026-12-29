from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from hook_fixtures import install_fake
from script_under_test import REPOSITORY_ROOT, load_script

child_process = load_script("child_process", REPOSITORY_ROOT / "plugins" / "atelier" / "hooks")


def test_a_failing_program_under_check_raises_with_its_code_and_output(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    install_fake(tmp_path, "failing", f"#!{sys.executable}\nimport sys\nsys.stdout.write('out')\nsys.stderr.write('err')\nsys.exit(7)\n")
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    with pytest.raises(subprocess.CalledProcessError) as raised:
        child_process.run(["failing"], check=True)
    assert (raised.value.returncode, raised.value.stdout, raised.value.stderr) == (7, "out", "err")
