from __future__ import annotations

import os
import sys
import time
from pathlib import Path

import pytest

from hook_fixtures import install_fake
from script_under_test import REPOSITORY_ROOT, load_script

scripts = REPOSITORY_ROOT / "plugins" / "atelier" / "skills" / "pc-security" / "scripts"
system_facts = load_script("system_facts", scripts)
scan_home = load_script("scan_home", scripts)

# Each fake prints what the real tool prints on a machine with these facts; FAKE_MODE makes it fail or hang.
FAKE_TOOLS = {
    "ss": "tcp LISTEN 0 4096 127.0.0.1:631 0.0.0.0:*\nudp UNCONN 0 0 0.0.0.0:5353 0.0.0.0:*\n",
    "apt": "Listing...\nbash/stable 5.3 amd64 [upgradable from: 5.2]\ncurl/stable 8.0 amd64 [upgradable from: 7.9]\n",
    "lsblk": "sda disk\nsda1 part ext4\nsda2 part crypto_LUKS\ncryptroot crypt ext4\nloop0 loop squashfs\n",
    "apt-mark": "git\nvim\n",
    "snap": "Name Version Rev Tracking Publisher Notes\nfirefox 130 1 latest/stable mozilla -\n",
    "flatpak": "org.gimp.GIMP\n",
}


def fake_tool(name: str, output: str) -> str:
    return (
        f"#!{sys.executable}\nimport os, sys, time\n"
        "mode = os.environ.get('FAKE_MODE', '')\n"
        "if mode == 'hang':\n    time.sleep(30)\n"
        "if mode == 'fail':\n    sys.stderr.write('boom')\n    sys.exit(3)\n"
        f"sys.stdout.write({output!r})\n"
    )


@pytest.fixture
def machine(tmp_path, monkeypatch) -> Path:
    """A temporary home and a PATH holding fake tools in front of the real ones."""
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    for name, output in FAKE_TOOLS.items():
        install_fake(bin_directory, name, fake_tool(name, output))
    monkeypatch.setenv("PATH", f"{bin_directory}{os.pathsep}{os.environ['PATH']}")
    home = tmp_path / "home"
    home.mkdir()
    return home


def ss_checks_timing_out_after(timeout: float) -> tuple:
    return tuple(system_facts.Check(check.heading, check.argv, timeout, check.summarise) for check in system_facts.CHECKS if check.argv[0] == "ss")


def process_is_gone(pid: int, deadline: float = 10.0) -> bool:
    """True once the process no longer runs: it is absent or an unreaped zombie, which init may take a while to reap."""
    end = time.monotonic() + deadline
    while time.monotonic() < end:
        try:
            state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
        except FileNotFoundError:
            return True
        if state == "Z":
            return True
        time.sleep(0.05)
    return False


def facts_by_heading(home: Path, checks=system_facts.CHECKS) -> dict[str, tuple[str, ...]]:
    return {fact.heading: fact.lines for fact in system_facts.collect(home, checks)}


def test_every_check_lands_under_its_own_heading_summarised(machine):
    facts = facts_by_heading(machine)
    assert facts["Listening ports"] == ("tcp 127.0.0.1:631", "udp 0.0.0.0:5353")
    assert facts["Pending updates (apt)"] == ("2 upgradable", "bash", "curl")
    assert facts["Disk volumes and encryption"] == (
        "sda1  part  ext4  plain", "sda2  part  crypto_LUKS  encrypted", "cryptroot  crypt  ext4  encrypted",
    )
    assert facts["Apps chosen by hand (apt)"] == ("git", "vim")
    assert facts["Apps (snap)"] == ("firefox",)
    assert facts["Apps (flatpak)"] == ("org.gimp.GIMP",)


def test_a_world_writable_file_in_the_home_is_listed_with_its_mode_and_a_private_one_is_not(machine):
    loose, private = machine / "loose.txt", machine / "private.txt"
    loose.write_text("x")
    private.write_text("x")
    loose.chmod(0o666)
    private.chmod(0o600)
    rows = facts_by_heading(machine)["Files and folders in the home that anyone may write"]
    assert rows == (f"666 {loose}",)


def test_a_check_that_finds_nothing_says_none(machine):
    assert facts_by_heading(machine)["Files and folders in the home that anyone may write"] == ("none",)


def test_a_missing_tool_reads_not_checked_and_the_other_checks_still_run(machine, monkeypatch, tmp_path):
    (tmp_path / "bin" / "ss").unlink()
    monkeypatch.setenv("PATH", str(tmp_path / "bin"))
    facts = facts_by_heading(machine)
    assert facts["Listening ports"] == ("not checked: ss is not available",)
    assert facts["Apps (snap)"] == ("firefox",)


@pytest.mark.parametrize(
    ("mode", "timeout", "reason"),
    [("fail", 30.0, "not checked: ss exited with 3"), ("hang", 0.5, "not checked: ss gave no answer in 0.5 seconds")],
    ids=["a failing tool", "a tool that hangs past its timeout"],
)
def test_a_failing_or_hanging_tool_reads_not_checked_with_its_reason_and_shows_none_of_its_output(machine, monkeypatch, mode, timeout, reason):
    monkeypatch.setenv("FAKE_MODE", mode)
    short = ss_checks_timing_out_after(timeout)
    facts = facts_by_heading(machine, short)
    assert facts["Listening ports"] == (reason,)
    assert "boom" not in str(facts)


def test_a_hanging_tool_leaves_no_process_of_its_own_behind(machine, tmp_path):
    marker = tmp_path / "grandchild.pid"
    install_fake(
        tmp_path / "bin", "ss",
        f"#!{sys.executable}\nimport subprocess, sys, time\n"
        f"child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(300)'])\n"
        f"open({str(marker)!r}, 'w').write(str(child.pid))\n"
        "time.sleep(300)\n",
    )
    facts_by_heading(machine, ss_checks_timing_out_after(5.0))
    assert process_is_gone(int(marker.read_text()))


def test_a_long_list_is_cut_and_says_how_many_lines_are_left(machine, monkeypatch, tmp_path):
    names = "".join(f"pkg{number}\n" for number in range(system_facts.LINES_CAP + 5))
    install_fake(tmp_path / "bin", "apt-mark", fake_tool("apt-mark", names))
    lines = facts_by_heading(machine)["Apps chosen by hand (apt)"]
    assert (len(lines), lines[-1]) == (system_facts.LINES_CAP + 1, "... and 5 more")


def test_the_page_names_what_was_not_checked_for_lack_of_root(machine):
    assert facts_by_heading(machine)["Not checked"] == (system_facts.NOT_CHECKED_NEEDS_ROOT,)


def drive_scan_with_quality(machine, tmp_path, monkeypatch):
    quality = tmp_path / "quality-bin"
    quality.mkdir()
    install_fake(quality, "quality", f"#!{sys.executable}\nimport sys\n"
                 "if sys.argv[1:] == ['--version']:\n    print('quality 0.30.0 · pin')\nelse:\n    print('✓ clean · %d files · <1s' % (len(sys.stdin.buffer.read().split(b'\\0')) - 1))\n")
    monkeypatch.setenv("PATH", f"{quality}{os.pathsep}{os.environ['PATH']}")
    state = tmp_path / "state"
    code = scan_home.main(["--home", str(machine), "--state", str(state)])
    return code, state / scan_home.PAGE_FILE


def test_the_page_holds_the_facts_beside_the_secrets_sections_and_stays_private(machine, tmp_path, monkeypatch):
    code, page = drive_scan_with_quality(machine, tmp_path, monkeypatch)
    text = page.read_text()
    assert code == 0
    assert text.index("## Stores") < text.index("## Listening ports") < text.index("## Not checked")
    assert "- tcp 127.0.0.1:631" in text
    assert page.stat().st_mode & 0o777 == 0o600


def test_a_hostile_file_name_is_escaped_on_the_page(machine, tmp_path, monkeypatch):
    hostile = machine / "k\x1b\u202e.txt"
    hostile.write_text("x")
    hostile.chmod(0o666)
    _, page = drive_scan_with_quality(machine, tmp_path, monkeypatch)
    text = page.read_text()
    assert "Files and folders in the home that anyone may write" in text
    assert "\x1b" not in text
    assert "\u202e" not in text


def test_a_file_name_that_is_not_valid_utf8_does_not_fail_the_run_and_is_still_listed(machine, tmp_path, monkeypatch):
    odd = os.fsencode(machine) + b"/caf\xe9.txt"
    with open(odd, "w") as handle:
        handle.write("x")
    os.chmod(odd, 0o666)
    code, page = drive_scan_with_quality(machine, tmp_path, monkeypatch)
    text = page.read_text()
    assert code == 0
    assert "Files and folders in the home that anyone may write" in text
    assert "caf" in text.split("Files and folders in the home that anyone may write", 1)[1]
