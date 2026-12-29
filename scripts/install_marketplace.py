#!/usr/bin/env python3
"""Install or update the atelier plugin for every provider CLI found, link the contract and probe-run, and deliver the shared Claude Code settings."""
# ruff: noqa: T201 - the install command reports what it ran and found

from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple

import sync_agents
from agent_line import Refusal

# The plugin's hooks directory owns how a child process starts; the antigravity tree stages it too.
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugins" / "atelier" / "hooks"))
import child_process
from json_value import Json, JsonObject, json_collection, json_object, json_scalar


REPO_ROOT = Path(__file__).resolve().parents[1]
ATELIER_PLUGIN = REPO_ROOT / "plugins" / "atelier"
CONTRACT = REPO_ROOT / "docs" / "contract" / "CONTRACT.md"
GITHUB_URL = "git@github.com:overnightworks/marketplace.git"
MARKETPLACE = "atelier"
PLUGIN = "atelier@atelier"

ANTIGRAVITY_RULES_DIR = Path(".gemini") / "config" / "rules"
ANTIGRAVITY_CONTRACT_PREFIX = "atelier-contract-"
ANTIGRAVITY_RULE_BYTE_LIMIT = 24_000

PROBE_RUN = REPO_ROOT / "scripts" / "probe_run.sh"

SHIPPED_SETTINGS = REPO_ROOT / "scripts" / "claude-managed.json"
MANAGED_SETTINGS_COPY = Path(".local") / "share" / "marketplace" / "claude-managed.json"
USER_SETTINGS = Path(".claude") / "settings.json"
MANAGED_DROP_IN = Path("/etc/claude-code/managed-settings.d/50-marketplace.json")


@dataclass(frozen=True)
class OwnedSetting:
    """A setting marketplace owns: its path of keys, and the value type with the check that holds it."""

    path: tuple[str, ...]
    description: str
    holds: Callable[[Json], bool]


# The shipped file may hold nothing else, and the install removes exactly these from the user file.
OWNED = (
    OwnedSetting(("env", "PYTEST_XDIST_AUTO_NUM_WORKERS"), "a string", lambda value: isinstance(value, str)),
    OwnedSetting(("env", "CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS"), "a string", lambda value: isinstance(value, str)),
    OwnedSetting(
        ("autoMode", "allow"), "a list of strings", lambda value: isinstance(value, list) and all(isinstance(item, str) for item in value)
    ),
    OwnedSetting(("autoCompactEnabled",), "a boolean", lambda value: isinstance(value, bool)),
    OwnedSetting(("autoCompactWindow",), "an integer", lambda value: isinstance(value, int) and not isinstance(value, bool)),
)


def owned_keys_by_top_level_key() -> dict[str, tuple[str, ...] | None]:
    """Map each owned top-level key to the nested keys it owns, or to None when the whole key is owned."""
    owned: dict[str, tuple[str, ...] | None] = {}
    for setting in OWNED:
        key, *nested = setting.path
        owned[key] = (*(owned.get(key) or ()), *nested) if nested else None
    return owned


OWNED_SETTINGS = owned_keys_by_top_level_key()

LOCAL_BIN = Path(".local") / "bin"
NEW_FILE_MODE = 0o644
ABSENT = object()  # distinguishes a missing key from one holding null or false


class SharedLink(NamedTuple):
    relative: Path
    target: Path
    relinkable_into_checkout: bool


LINKS = (
    SharedLink(Path(".claude") / "CLAUDE.md", CONTRACT, True),
    SharedLink(Path(".codex") / "AGENTS.md", CONTRACT, True),
    SharedLink(LOCAL_BIN / "probe-run", PROBE_RUN, False),
)

RELOAD_STEP = "Reload: run /reload-plugins in Claude Code, start a new Codex thread, and start a new Antigravity session."
CODEX_PROCESS_NAME = "codex"
CODEX_DAEMON_ARGUMENT = "app-server"
CODEX_POLL_SECONDS = 30
CODEX_WAIT_NOTE = "Codex removes the installed version directory on update, so the update waits for a gap between Codex jobs; the always-on app-server does not count as a job."


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        home = Path.home()
        user_file = home / USER_SETTINGS
        user_settings = read_json_object(user_file) if user_file.exists() else None
        link_shared_files(home)
        sync_antigravity_contract(home)
        warn_when_probe_run_is_off_path(home)
        install_managed_settings(home)
        if user_settings is not None:
            strip_owned_settings_from_user_file(user_file, user_settings, linked=is_link_to(MANAGED_DROP_IN, home / MANAGED_SETTINGS_COPY))
        install_claude(from_checkout=args.from_checkout)
        install_antigravity()
        install_codex(from_checkout=args.from_checkout)
    except InstallError as error:
        print(f"install_marketplace.py: {error}", file=sys.stderr)
        return error.exit_status
    print(RELOAD_STEP)
    return 0


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--from-checkout",
        action="store_true",
        help="add the marketplace from this checkout instead of GitHub",
    )
    return parser.parse_args(argv)


class InstallError(Exception):
    def __init__(self, message: str, exit_status: int = 1) -> None:
        super().__init__(message)
        self.exit_status = exit_status


def link_shared_files(home: Path) -> None:
    """Link the contract and probe-run where missing; refuse before touching anything else."""
    links = {home / shared.relative: shared for shared in LINKS}
    missing = {link: shared for link, shared in links.items() if not is_link_to(link, shared.target)}
    for link, shared in missing.items():
        if (link.is_symlink() or link.exists()) and not (shared.relinkable_into_checkout and points_into_checkout(link)):
            raise InstallError(f"{link} exists and is not a link to {shared.target}; leaving it unchanged")
    for link, shared in missing.items():
        if link.is_symlink():
            replace_link(link, shared.target)
            print(f"relinked {link} -> {shared.target}")
        else:
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(shared.target)
            print(f"linked {link} -> {shared.target}")
    for link, shared in links.items():
        if link not in missing:
            print(f"{link} already links {shared.target.name}")


def points_into_checkout(link: Path) -> bool:
    """Whether the link's stored target, read against the link's directory and not followed, lies inside this checkout."""
    if not link.is_symlink():
        return False
    stored_target = Path(os.path.normpath(link.parent / os.readlink(link)))
    return stored_target.is_relative_to(REPO_ROOT)


def replace_link(link: Path, target: Path) -> None:
    """Point an existing link at target in one step, so a reader sees the old or the new target and never none."""
    temporary = link.with_name(f".{link.name}.{os.getpid()}.tmp")
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(target)
    try:
        temporary.replace(link)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def install_managed_settings(home: Path) -> None:
    """Copy the validated shipped settings under home and say how to link them; a file that fails validation leaves the previous copy intact."""
    shipped = read_json_object(SHIPPED_SETTINGS)
    unowned = find_unowned_settings(shipped)
    if unowned:
        raise InstallError(f"{SHIPPED_SETTINGS} holds settings marketplace does not own: {', '.join(unowned)}")
    mistyped = find_mistyped_settings(shipped)
    if mistyped:
        raise InstallError(f"{SHIPPED_SETTINGS} holds settings of the wrong type: {', '.join(mistyped)}")
    copy = home / MANAGED_SETTINGS_COPY
    copy.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(copy, SHIPPED_SETTINGS.read_text(encoding="utf-8"))
    print(f"copied {SHIPPED_SETTINGS.name} to {copy}")
    if not is_link_to(MANAGED_DROP_IN, copy):
        print("One-time step, run it yourself (install_marketplace.py never runs sudo):")
        quoted_copy, quoted_drop_in = shlex.quote(str(copy)), shlex.quote(str(MANAGED_DROP_IN))
        print(f"  sudo mkdir -p {shlex.quote(str(MANAGED_DROP_IN.parent))} && sudo ln -sfn {quoted_copy} {quoted_drop_in}")
        print("Recovery if Claude Code stops starting:")
        print(f"  sudo rm {quoted_drop_in}")


def find_unowned_settings(settings: JsonObject) -> list[str]:
    """Name every shipped path outside OWNED_SETTINGS; a nested key that is not an object counts as unowned."""
    unowned: list[str] = []
    for key, value in settings.items():
        owned_keys = OWNED_SETTINGS.get(key, ())
        if key not in OWNED_SETTINGS:
            unowned.append(key)
        elif owned_keys is not None:
            if isinstance(value, dict):
                unowned.extend(f"{key}.{nested}" for nested in value if nested not in owned_keys)
            else:
                unowned.append(key)
    return unowned


def find_mistyped_settings(settings: JsonObject) -> list[str]:
    """Name every owned shipped value whose type is wrong; only paths that hold a value count."""
    mistyped: list[str] = []
    for setting in OWNED:
        value: Json = settings
        for part in setting.path:
            if not isinstance(value, dict) or part not in value:
                break
            value = value[part]
        else:
            if not setting.holds(value):
                mistyped.append(f"{'.'.join(setting.path)} must be {setting.description}")
    return mistyped


def strip_owned_settings_from_user_file(user_file: Path, settings: JsonObject, *, linked: bool) -> None:
    """Remove the owned settings from the user file once the drop-in links the installed copy, so a value is never in neither layer; writes only when one was there."""
    removed = [path for key, owned_keys in OWNED_SETTINGS.items() for path in remove_owned(settings, key, owned_keys)]
    if not removed:
        return
    if not linked:
        print(f"{user_file} keeps its shipped settings ({', '.join(removed)}) until the drop-in links the copy; the next install removes them")
        return
    write_atomically(user_file, json.dumps(settings, indent=2, ensure_ascii=False) + "\n")
    print(f"removed from {user_file}, now shipped: {', '.join(removed)}")


def remove_owned(settings: JsonObject, key: str, owned_keys: tuple[str, ...] | None) -> list[str]:
    """Delete one owned entry from settings and return its dotted paths; a container this empties goes too."""
    if owned_keys is None:
        return [key] if settings.pop(key, ABSENT) is not ABSENT else []
    container = settings.get(key)
    if not isinstance(container, dict):
        return []
    removed = [f"{key}.{nested}" for nested in owned_keys if container.pop(nested, ABSENT) is not ABSENT]
    if removed and not container:
        del settings[key]
    return removed


def read_json_object(path: Path) -> JsonObject:
    try:
        settings: Json = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise InstallError(f"{path} cannot be read as JSON: {error}") from error
    if not isinstance(settings, dict):
        raise InstallError(f"{path} is not a JSON object")
    return settings


def write_atomically(path: Path, text: str) -> None:
    """Replace path in one step, keeping its mode and following a link, so a reader never sees half a file; the text sits in a private, uniquely named file until it is complete."""
    target = path.resolve()
    mode = stat.S_IMODE(target.stat().st_mode) if target.exists() else NEW_FILE_MODE
    descriptor, temporary_name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(text)
        temporary.chmod(mode)
        temporary.replace(target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def warn_when_probe_run_is_off_path(home: Path) -> None:
    bin_directory = home / LOCAL_BIN
    on_path = any(Path(entry) == bin_directory for entry in os.environ.get("PATH", "").split(os.pathsep) if entry)
    if not on_path:
        print(f"warning: {bin_directory} is not on PATH, so a shell cannot find probe-run; add it to PATH", file=sys.stderr)


def is_link_to(link: Path, target: Path) -> bool:
    return link.is_symlink() and link.resolve() == target.resolve()


def install_codex(*, from_checkout: bool) -> None:
    codex = shutil.which("codex")
    if codex is None:
        print("codex: not on PATH, skipped")
        return
    wait_for_codex_gap()
    listed = json_object(run_json([codex, "plugin", "marketplace", "list", "--json"]))
    marketplaces = {
        json_scalar(entry["name"]): entry for entry in map(json_object, json_collection(listed["marketplaces"]))
    }
    existing = marketplaces.get(MARKETPLACE)
    if existing is None:
        source = [str(REPO_ROOT)] if from_checkout else [GITHUB_URL, "--ref", "main"]
        run([codex, "plugin", "marketplace", "add", *source])
    elif json_object(existing.get("marketplaceSource", {})).get("sourceType") != "local":
        run([codex, "plugin", "marketplace", "upgrade", MARKETPLACE])
    run([codex, "plugin", "add", PLUGIN])
    print(f"codex: {MARKETPLACE} installed or updated. {CODEX_WAIT_NOTE}")


def wait_for_codex_gap() -> None:
    """Block until no Codex job runs; the script's own Codex subcommands start after this."""
    while jobs := find_codex_jobs():
        print(f"codex: waiting for a gap before updating: {', '.join(map(describe_job, jobs))}")
        pause(CODEX_POLL_SECONDS)


@dataclass(frozen=True)
class CodexJob:
    """A process the update waits for; an unreadable age or directory is None."""

    pid: str
    age_seconds: float | None
    directory: str | None


def describe_job(job: CodexJob) -> str:
    age = "?" if job.age_seconds is None else format_age(job.age_seconds)
    return f"{job.pid} ({age}, {job.directory or '?'})"


def format_age(seconds: float) -> str:
    minutes = int(seconds // 60)
    return f"{minutes // 60}h{minutes % 60:02d}m" if minutes >= 60 else f"{minutes}m"


def find_codex_jobs(process_root: Path = Path("/proc")) -> list[CodexJob]:
    return [
        CodexJob(
            pid=name_file.parent.name,
            age_seconds=read_process_age(name_file.parent, process_root / "uptime"),
            directory=read_process_directory(name_file.parent),
        )
        for name_file in process_root.glob("[0-9]*/comm")
        if read_process_name(name_file) == CODEX_PROCESS_NAME
        and not is_app_server(name_file.with_name("cmdline"))
    ]


def read_process_age(process_directory: Path, uptime_file: Path) -> float | None:
    try:
        status = (process_directory / "stat").read_text()
        started_ticks = int(status.rpartition(")")[2].split()[19])  # field 22 of stat
        uptime_seconds = float(uptime_file.read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return None
    return uptime_seconds - started_ticks / os.sysconf("SC_CLK_TCK")


def read_process_directory(process_directory: Path) -> str | None:
    try:
        return str(os.readlink(process_directory / "cwd"))
    except OSError:
        return None


def read_process_name(name_file: Path) -> str | None:
    try:
        return name_file.read_text().strip()
    except OSError:  # the process ended between listing and reading
        return None


def is_app_server(command_line_file: Path) -> bool:
    """The always-on daemon serves threads and never ends; an unreadable command line counts as a job."""
    try:
        arguments = command_line_file.read_bytes().split(b"\0")
    except OSError:
        return False
    return arguments[1:2] == [CODEX_DAEMON_ARGUMENT.encode()]


def pause(seconds: float) -> None:
    time.sleep(seconds)


def sync_antigravity_contract(home: Path) -> None:
    """Split CONTRACT.md into Antigravity always_on rules under ~/.gemini/config/rules/ within the 24 KB cap."""
    rendered = render_antigravity_contract_files(CONTRACT.read_text(encoding="utf-8"))
    rules_dir = home / ANTIGRAVITY_RULES_DIR
    if rules_dir.is_symlink() or (rules_dir.exists() and not rules_dir.is_dir()):
        raise InstallError(f"{rules_dir} exists and is not a directory; leaving it unchanged")
    existing = sorted(rules_dir.glob(f"{ANTIGRAVITY_CONTRACT_PREFIX}*.md")) if rules_dir.exists() else []
    for path in sorted({rules_dir / name for name in rendered} | set(existing)):
        if path.is_symlink() or path.is_dir():
            raise InstallError(f"{path} is a symlink or directory; leaving {rules_dir} unchanged")
    rules_dir.mkdir(parents=True, exist_ok=True)
    for name, content in rendered.items():
        write_atomically(rules_dir / name, content)
    for stale in existing:
        if stale.name not in rendered:
            stale.unlink()
    print(f"synced {len(rendered)} Antigravity contract rule(s) in {rules_dir}")


def render_antigravity_contract_files(text: str) -> dict[str, str]:
    """Split Markdown on top-level `# ` headings and wrap each chunk in Antigravity always_on frontmatter."""
    chunks = [part.strip() for part in re.split(r"(?m)^(?=# )", text) if part.strip()]
    if not chunks:
        raise InstallError("Antigravity contract source is empty")
    files: dict[str, str] = {}
    for index, chunk in enumerate(chunks, start=1):
        first_line = chunk.splitlines()[0]
        heading = first_line[2:].strip() if first_line.startswith("# ") else None
        description = f"Atelier global contract ({heading})" if heading else "Atelier global contract"
        rendered = f"---\ntrigger: always_on\ndescription: {json.dumps(description, ensure_ascii=False)}\n---\n\n{chunk}\n"
        size = len(rendered.encode("utf-8"))
        if size > ANTIGRAVITY_RULE_BYTE_LIMIT:
            raise InstallError(
                f"Antigravity rule {ANTIGRAVITY_CONTRACT_PREFIX}{index}.md is {size} UTF-8 bytes, "
                f"over the {ANTIGRAVITY_RULE_BYTE_LIMIT}-byte limit"
            )
        files[f"{ANTIGRAVITY_CONTRACT_PREFIX}{index}.md"] = rendered
    return files


def install_antigravity() -> None:
    agy = shutil.which("agy")
    if agy is None:
        print("agy: not on PATH, skipped")
        return
    with tempfile.TemporaryDirectory(prefix="atelier-agy-plugin-") as staging_root:
        staged_dir = Path(staging_root) / MARKETPLACE
        stage_antigravity_plugin(staged_dir)
        run([agy, "plugin", "install", str(staged_dir)])
    print(f"agy: {MARKETPLACE} installed or updated")


def stage_antigravity_plugin(target_dir: Path) -> None:
    """Build a clean native Antigravity plugin tree in target_dir from the single repository sources."""
    manifest = build_antigravity_manifest(ATELIER_PLUGIN / ".claude-plugin" / "plugin.json")
    mcp_config = build_antigravity_mcp_config(ATELIER_PLUGIN / ".mcp.json")
    try:
        agents = sync_agents.build_antigravity_agents(
            source_dir=ATELIER_PLUGIN / "agents", repo_root=ATELIER_PLUGIN
        )
    except Refusal as refusal:
        raise InstallError(str(refusal)) from refusal

    target_dir.mkdir(parents=True, exist_ok=True)
    (target_dir / "plugin.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (target_dir / "mcp_config.json").write_text(
        json.dumps(mcp_config, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    shutil.copytree(
        ATELIER_PLUGIN / "skills",
        target_dir / "skills",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )
    # Skill scripts import these hook modules from the sibling hooks directory.
    (target_dir / "hooks").mkdir()
    for module in ("contract_change.py", "child_process.py", "json_value.py"):
        shutil.copy2(ATELIER_PLUGIN / "hooks" / module, target_dir / "hooks" / module)
    agents_dir = target_dir / "agents"
    agents_dir.mkdir()
    for filename, content in agents.items():
        (agents_dir / filename).write_text(content, encoding="utf-8")


def build_antigravity_manifest(source: Path) -> dict[str, object]:
    raw = read_json_object(source)
    if "version" in raw:
        raise InstallError(f"{source} must not declare a version")
    manifest: dict[str, object] = {}
    for key in ("name", "displayName", "description"):
        value = raw.get(key)
        if not isinstance(value, str) or not value.strip():
            raise InstallError(f"{source} field `{key}` must be a non-empty string")
        manifest[key] = value
    author = raw.get("author")
    valid_author = (isinstance(author, str) and bool(author.strip())) or (
        isinstance(author, dict) and bool(author)
    )
    if not valid_author:
        raise InstallError(f"{source} field `author` must be a non-empty string or object")
    manifest["author"] = author
    return manifest


def build_antigravity_mcp_config(source: Path) -> dict[str, object]:
    raw = read_json_object(source)
    refusal = InstallError(f"{source} field `mcpServers` must be an object of server objects")
    servers = raw.get("mcpServers")
    if not isinstance(servers, dict):
        raise refusal
    cleaned: dict[str, JsonObject] = {}
    for name, config in servers.items():
        if not isinstance(config, dict):
            raise refusal
        cleaned[name] = {key: value for key, value in config.items() if not (key == "type" and value == "stdio")}
    return {"mcpServers": cleaned}


def install_claude(*, from_checkout: bool) -> None:
    claude = shutil.which("claude")
    if claude is None:
        print("claude: not on PATH, skipped")
        return
    listed = json_collection(run_json([claude, "plugin", "marketplace", "list", "--json"]))
    marketplaces = {json_scalar(json_object(entry)["name"]) for entry in listed}
    if MARKETPLACE in marketplaces:
        run([claude, "plugin", "marketplace", "update", MARKETPLACE])
    else:
        run([claude, "plugin", "marketplace", "add", str(REPO_ROOT) if from_checkout else GITHUB_URL])
    plugins = json_collection(run_json([claude, "plugin", "list", "--json"]))
    installed = {json_scalar(json_object(entry)["id"]) for entry in plugins}
    run([claude, "plugin", "update" if PLUGIN in installed else "install", PLUGIN])
    print(f"claude: {MARKETPLACE} installed or updated")


def run(command: list[str], *, show_output: bool = True) -> subprocess.CompletedProcess[str]:
    if show_output:
        print("+ " + " ".join(command))
    result = child_process.run(command)
    if show_output:
        sys.stdout.write(result.stdout)
    sys.stderr.write(result.stderr)
    if result.returncode != 0:
        raise InstallError(f"{' '.join(command)} exited with status {result.returncode}", result.returncode)
    return result


def run_json(command: list[str]) -> Json:
    return json.loads(run(command, show_output=False).stdout)


if __name__ == "__main__":
    raise SystemExit(main())
