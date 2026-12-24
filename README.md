# Atelier Marketplace

Atelier is the operator's shared agent toolkit: a plugin of skills,
provider-native agents and Claude Code workflows for Claude Code, Codex and
Antigravity, plus the agent contract and code policy that Claude Code, Codex,
Antigravity and Grok all read: one file for every agent and one more for the
head. It serves the agent sessions across the overnightworks repositories.

Licensed under the [MIT License](LICENSE).

## Layout

- `plugins/atelier/` is the plugin: `skills/` is shared by Claude Code, Codex
  and Antigravity, `agents/` holds the Markdown source of every agent (loaded
  directly by Claude Code), and `workflows/` holds the Claude Code workflows.
- `plugins/atelier/bin/` holds the commands the plugin puts on the Bash `PATH` of a Claude Code session
  (after a reload): `atelier_relay.py` runs the lane printer whose git blob id it is given. The printer,
  `plugins/atelier/lane/printer.py`, runs the commands of one relay step and prints one CRC-guarded line;
  it is not bundled, `lane.js` carries its blob id (`PRINTER_BLOB`) and the JSON block of the values the printer
  and the lane script share (`RELAY_SHARED`), both from the generated part `plugins/atelier/lane/baked.js`, so a
  relay call is a launcher call of a few hundred characters and no agent types the printer's source.
- `plugins/atelier/hooks/` holds the Claude Code hooks, registered by
  `claude-hooks.json`: `contract_change.py` tells a running head the changed
  lines of the Markdown files of `docs/contract/` at its next prompt or tool batch
  and, after a compaction, orders it to read `HEAD.md` again, and
  `fleet_plans.py` shows it the open fleet-wide plans (`aco fleet-plans`) when
  its prompt names a repository action such as a rename or a publication.
  `oom_first.py` raises the session's `oom_score_adj` to 1000 at its start, so
  at an out-of-memory kill the session and what it started rank with the
  platform's BestEffort pods. `resume_cap.py` refuses a `SendMessage` resume
  of a finished subagent past the context limit of `HEAD.md`, Steps.
  `kill_scope.py` refuses a kill by name or pattern that would reach another
  session's process, and `trash_ask.py` makes the operator confirm each batch
  `/pc-tidy`'s trash script would move, showing every path (it refuses a call
  over 4,000 characters, a limit that keeps a margin below where the prompt stops showing a command whole); both parse the
  command with `command_words.py`.
  `child_process.py` is the one starter of processes for every Python program of
  the plugin and of `scripts/`, except the launcher and the printer, which run
  standalone.
- `plugins/atelier/.mcp.json` registers aco's MCP server (`aco mcp`) for Claude
  Code, Codex and Antigravity (the installer writes it as `mcp_config.json` in
  the staged Antigravity plugin with stdio `"type"` stripped).
- `plugins/atelier/.codex/agents/` is generated from `agents/`; change the
  Markdown source and run `python3 scripts/sync_agents.py`, never edit the
  generated files. Antigravity helper agents are rendered from the same
  `agents/` source at install time without committing generated files.
  An agent whose `atelier-agent` comment carries `{"codex":false}` (today `relay`
  and the two session roles, `hr-manager` and `product-owner`) is Claude-only and
  gets no Codex or Antigravity translation. A session role has no body: its `mandate` names the text
  that owns it. `python3 scripts/organisation_graph.py` reads every agent file and
  workflow file and prints who starts each role and workflow, in the format of
  `scripts/organisation.schema.json`. It also refuses an `agent` in
  `.claude/settings.json` that names no session role, a helper that names a tool
  of a server in `.mcp.json`, and a session role that names such a server by wildcard.
- `.agents/plugins/marketplace.json` and `.claude-plugin/marketplace.json` are
  the Codex and Claude Code marketplace catalogs.
- `docs/contract/CONTRACT.md` is the operator's contract and code policy for every
  agent; `docs/contract/HEAD.md` beside it is the part only the head reads, and
  `docs/contract/OPERATORS.md` his bounds.
- `scripts/claude-managed.json` holds the Claude Code settings every session
  shares: the contract's test-worker count, the auto-mode allow rules and
  auto-compact. It never holds private repository names or machine values; those
  stay in `~/.claude/settings.json`.
- A head starts the lane by its name, `atelier:lane`, with the Workflow tool.
  The name resolves to the plugin version the session loaded at its start: after
  an install, a running session runs the new version only once the operator types
  `/reload-plugins`, or in a new session, whatever the checkout or the plugin
  cache holds meanwhile. The lane's input check compares its script with the
  installed build the cache names, so a head in a long-lived session whose named
  lane is refused copies the installed `workflows/lane.js` the refusal names into
  its scratchpad and starts that copy with `scriptPath` and the same arguments.
  The lane runs as one script,
  `plugins/atelier/workflows/lane.js`, snapshotted when a run starts, so a
  `/reload-plugins` cannot swap a part of a running lane. Its parts under
  `plugins/atelier/lane/` are ES modules that import each other by name, and
  `node scripts/build_lane.mjs` joins them into that script, each after the parts
  it imports and in a scope of its own. A run from a checkout
  first installs the checkout with `python3 scripts/install_marketplace.py --from-checkout`.
  An install keeps a marketplace's existing source, so a marketplace added with
  that flag stays the checkout.

## Install And Update

```bash
python3 scripts/install_marketplace.py
```

The same command serves a first install and every later update;
`--from-checkout` adds the Claude Code and Codex marketplaces from this checkout,
for developing it (Antigravity always stages from this checkout).
It also links the contract into Claude Code's and Codex's user-level instructions
and splits it on top-level `# ` headings into Antigravity `always_on` rules under
`~/.gemini/config/rules/atelier-contract-*.md` so each file stays within
Antigravity's 24,000-byte rule limit (see [Architecture](docs/ARCHITECTURE.md));
a contract link that points into this checkout is re-pointed, any other existing
path or an Antigravity rules directory/target symlink, directory or oversized
chunk is refused before writing. When `agy` is on `PATH`, the install stages a
native Antigravity plugin (`plugin.json`, `mcp_config.json`, `skills/`, and
translated helper `agents/`) in a temporary directory and runs `agy plugin install`.
It links `scripts/probe_run.sh` as `probe-run`, which starts a
probe stack once the machine's load allows (`probe-run --wait-only` waits for that room alone), into `~/.local/bin`, which must be on your `PATH`
(the script warns when it is not). `probe-run` runs the stack in a network namespace of its own, so the
bridge and veth changes other sessions' containers cause never reach a browser proof; host ports on `127.0.0.1` stay reachable on `localhost` (the namespace is IPv4 only, so a host listener on `::1` alone is not), the stack keeps the starter's uid and gid, and a container that calls back to a server inside the namespace is not reached. `-p PORT` (repeatable) forwards TCP connections to `127.0.0.1:PORT` on the host to `127.0.0.1:PORT` in the namespace, where they arrive from `127.0.0.1`, so a browser on the host reaches a server the stack binds there; the caller chooses PORT before the start. No other inbound TCP or UDP port is forwarded and nothing is bound on the host beyond `127.0.0.1`, so a server on every address in the namespace is not reached from the local network. The namespace needs
`pasta` from the `passt` package (`sudo apt install passt`) and an `unshare` with `--map-user` (util-linux 2.38 or newer), and `probe-run` fails without them.

The install also validates `scripts/claude-managed.json` and copies it to
`~/.local/share/marketplace/claude-managed.json`; a file that is not valid
leaves the previous copy in place and fails the install. Claude Code reads that
copy as a managed-settings drop-in, which only you can link, once: while
`/etc/claude-code/managed-settings.d/50-marketplace.json` is not a link to the
copy, the install prints the `sudo` line for it and the `sudo rm` line that
undoes it. Managed values beat `~/.claude/settings.json`, so once the drop-in
links the copy the install removes the keys the file ships from the user file
and leaves every other key; until then it leaves the user file alone and says
so. An unreadable user file or a shipped value of the wrong type fails the
install before the copy or a `sudo` line.

`codex plugin add` removes the previously installed version directory, so the
script waits until no Codex job runs before it updates Codex. Afterwards run
`/reload-plugins` in Claude Code, start a new Codex thread, or start a new
Antigravity session.

No manifest carries a `version`: updates reach Codex and Antigravity only through
`scripts/install_marketplace.py`; Claude Code shows the version as a commit SHA,
Codex shows `local`, and Antigravity installs a staged copy without a pinned version.

## Read On

- [Vision](docs/VISION.md): why marketplace exists, who uses it today and what
  it deliberately is not.
- [Architecture](docs/ARCHITECTURE.md): where agent guidance lives and why it
  is never copied.
- [Contract and code policy](docs/contract/CONTRACT.md): the rules every agent
  follows; [head contract](docs/contract/HEAD.md): the rules the head adds;
  [bounds](docs/contract/OPERATORS.md): the bounds the operator sets.

## Verify

CI runs these checks, and the `overnightworks/quality` gate on top; the org
ruleset requires its `quality / verdict` check to merge into `main`.

```bash
python3 scripts/sync_agents.py --check
node scripts/build_lane.mjs --check
python3 scripts/check_skills.py
python3 scripts/check_references.py
python3 scripts/organisation_graph.py
node scripts/check_workflow_meta.mjs plugins/*/workflows/*.js
```

Locally, run only the test module your change touches; the full suites run in
CI on the pushed branch.

```bash
uv run pytest tests/test_<module>.py
node --test tests/<file>.test.mjs
```
