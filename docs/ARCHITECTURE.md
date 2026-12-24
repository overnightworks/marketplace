# Architecture

Reader: a human operator or engineer asking where agent guidance lives and why
it is never copied. Install and verification commands live in the
[README](../README.md), rules in the [contract](contract/CONTRACT.md),
its [head part](contract/HEAD.md) and the operator's
[bounds](contract/OPERATORS.md), and
the list of documents a repository carries in the
[write-docs skill](../plugins/atelier/skills/write-docs/references/document-types.md#repository-document-set).
The [fleet standards](standards.md) index names each standard that covers
several of the operator's repositories and links to its owner.

## 1. Context and Scope

Guidance has three owners, and each reaches an agent by its own route: the
contract and code policy by a per-machine link or generated rule files, the
plugin by plugin install, and a repository's own facts through git. This
repository owns the first two, and the Claude Code settings every session
shares (section 5). Outside it stand the hosts that read the guidance (Claude
Code, Codex, Antigravity, Grok), the operator's machine, and every repository
the operator's agents work in.

```mermaid
flowchart LR
    subgraph marketplace["overnightworks/marketplace"]
        contract["docs/contract/CONTRACT.md<br/>contract + code policy"]
        headfile["docs/contract/HEAD.md<br/>head contract"]
        bounds["docs/contract/OPERATORS.md<br/>operator's bounds"]
        plugin["plugins/atelier<br/>skills, agents, workflows"]
        codexagents["plugins/atelier/.codex/agents<br/>generated from agents/"]
    end
    subgraph machine["each machine"]
        userfiles["~/.claude/CLAUDE.md<br/>~/.codex/AGENTS.md"]
        agyrules["~/.gemini/config/rules/<br/>atelier-contract-*.md"]
        host["Claude, Codex, Antigravity, Grok"]
    end
    subgraph repository["any repository"]
        facts["AGENTS.md (facts)<br/>CLAUDE.md = @AGENTS.md"]
        docs["docs/VISION.md<br/>docs/ARCHITECTURE.md, specs"]
    end
    contract -- symlink --> userfiles --> host
    contract -- split rules --> agyrules --> host
    headfile -- head reads beside the link --> host
    bounds -- read beside the link --> host
    plugin -- plugin install --> host
    plugin -- sync_agents --> codexagents
    facts -- git --> host
    docs -- git --> host
```

## 2. Building Block View

- `docs/contract/` holds the contract and code policy (`CONTRACT.md`, for every
  agent), the head contract (`HEAD.md`, for the head alone) and the operator's
  bounds (`OPERATORS.md`).
- `plugins/atelier/` is the plugin: skills shared by Claude Code, Codex and
  Antigravity, the Markdown source of every agent, and the Claude Code
  workflows. The Codex agent files are generated from that source and committed
  under `.codex/agents/`; Antigravity helper agents are rendered from the same
  source in memory at install time (with `inheritMcp: false` and mapped
  sandbox tools, never committed), both skipping agents marked Claude-only
  (`relay` and the session roles). The role files and the workflow files are the
  organisation's source, each naming its starter; `scripts/organisation_graph.py` is
  its only view, so a consumer takes the organisation from its output and never
  parses a role file.
  A role's line also holds `judge` (who judges its work), `loads` (the contract
  files its start delivers) and `workflows` (the workflows it may start).
  Only a role that holds its own session gets the plugin's servers: the reader
  refuses a helper that names a tool of one and a session role that names one by wildcard.
  A Claude session started at this checkout's root runs as the HR Manager: the
  tracked `.claude/settings.json` names its role file (`agent`) and the role aco
  stores on its cards and steps (`env.ACO_ROLE`), and the reader refuses an
  `agent` there that names no session role.
- The operator's two PC skills, `/pc-security` and `/pc-tidy`, live under
  `plugins/atelier/skills/` and run only when he types them. Both scan the home's
  files for secrets through one wrapper, `pc-security/scripts/scan_home.py`,
  which never shows a value.
- The lane is one workflow script, `plugins/atelier/workflows/lane.js`, because
  the Workflow runtime loads no module and snapshots only the script a run
  starts with. Its sources under `plugins/atelier/lane/` are ES modules without
  import cycles, which `scripts/build_lane.mjs` joins in the order of their
  imports, each in a function scope of its own and `main.js` last in a block,
  whose returns are the script's: a part reaches only what it imports, and a
  cycle or an unknown name stops the generator. The
  generator also writes `lane/baked.js`, the values only it knows: the printer's
  blob id and shared values, the reviewer rules and the build mark. `run.js`
  alone reads the script's arguments, so a test imports a part that does not
  reach it, while the flow tests run the shipped script and
  `scripts/map_lane_coverage.mjs` maps its coverage back to the parts.
- `scripts/install_marketplace.py` is the one installer: it links the contract
  for Claude Code and Codex, splits it into Antigravity `always_on` rules under
  `~/.gemini/config/rules/`, and has one branch per host (Claude Code,
  Antigravity staged in a temporary directory from this checkout, and Codex).
  The Codex and Antigravity agent translations both come from
  `scripts/sync_agents.py`; the other scripts check the sources. The
  [README](../README.md) owns the layout and commands.
- `plugins/atelier/hooks/child_process.py` is the one owner of starting a child
  process for every program that imports it: the hooks, session restart and the
  repository scripts (which import it from the plugin); the launcher and the
  printer keep their own because each runs standalone.

## 3. Runtime View

The core flow is an install: one command puts the contract and the plugin in
front of every host on the machine.

```mermaid
sequenceDiagram
    actor Operator
    participant Installer as scripts/install_marketplace.py
    participant Home as ~/.claude, ~/.codex, ~/.gemini/config/rules
    participant Hosts as claude, agy, codex CLIs
    Operator->>Installer: run
    Installer->>Home: link CONTRACT.md and sync split Antigravity rules
    Installer->>Hosts: marketplace/plugin install or update (staged for agy)
    Operator->>Hosts: new session or /reload-plugins
```

Grok reads `~/.claude/CLAUDE.md` through its Claude compatibility
(`compat.claude.agents`, on by default).

No provider loads `docs/contract/HEAD.md` by itself. `CONTRACT.md` tells the
head to read the whole file before its first answer, and again after a
compaction or a resume, with its file-reading tool at the path one command
prints; that command resolves the link and prints "HEAD.md not read" when it
fails. A helper is told apart by its first message, another agent's brief that
opens with the delegated line; it reads only a section of `HEAD.md` its brief
names.

A Claude Code head that is running when the contract changes learns of it
through the plugin's hook, `plugins/atelier/hooks/contract_change.py`. The host
runs it at session start, at each prompt and after each tool batch. It compares
the committed Markdown files of the contract directory the contract link points
into with the blobs the session last saw, and injects the changed lines with
the subjects of the commits that changed them, once per change. A subagent, a
workflow agent and a session whose first prompt opens with the delegated line
(read from the contract's "Head or helper" blockquote) get nothing. After a
compaction the hook gives a head, which a session without a stored role counts
as, the absolute path of `HEAD.md` and the order to read the whole file with the
Read tool before its next step; the compaction moves no stored state, so a
change the session has not seen is still told. Per-session state, only commit
and blob ids, the role and the last failure line, lives in the plugin's data
directory.

A second hook, `plugins/atelier/hooks/fleet_plans.py`, runs at each prompt. When
a head's prompt names a repository action (rename, publish, archive, migrate,
move, a new repository), it reads `aco fleet-plans --json` and injects at most
five of the open fleet-wide plans, as data under a fixed heading, once per
plan set; a failed read is said in one line, once per reason. It reuses the
contract hook's decision of who is a head, so a helper gets nothing. Its state,
plan and failure identifiers and the role, lives beside the contract hook's.

A third hook, `plugins/atelier/hooks/oom_first.py`, runs at session start and
writes 1000 to the `oom_score_adj` of the session's process, which the
processes it starts inherit, so at an out-of-memory kill agent work ranks level
with the platform's BestEffort pods instead of behind them. The process is the
pid in the hook's own `CLAUDE_PID`, accepted only when it is an ancestor of the
hook. A failure is said in a `systemMessage` and never blocks the session.

A fourth hook, `plugins/atelier/hooks/resume_cap.py`, runs before each
`SendMessage` and refuses a resume of a finished subagent of the head's own
session whose last context is past 200k tokens, which was compacted, or whose
size it cannot read, quoting the sentence of `HEAD.md`, Steps that holds the
number. It reads the subagent's transcript and `meta.json` beside the session's
transcript, internal formats of Claude Code. A message that opens with the
turn-cap phrase, and one to a name, a peer session, an unknown id or a running
agent, passes. It is a tripwire under `CONTRACT.md`, Reviews ('The exception is a
**tripwire**'): an aid for cooperative agents that can be bypassed only under the
operator's identity, filters no outside text and serves no protective check. It
fires in every Claude session on this machine, `claude -p` helpers included,
and its contract is the cases above. The boundary that stops a non-cooperative
agent is an OS user of its own for each agent. Agents addressed by name, Codex,
Antigravity and Grok heads (which run no hooks), the purpose of a resume and
messages to workflow agents are outside it.

A fifth hook, `plugins/atelier/hooks/kill_scope.py`, runs before each `Bash`
call and refuses a kill by name or pattern that would reach a process of
another session. The command is tokenised with `shlex`; a word in command
position (also after `sudo`, `timeout`, `env`, `nohup`, `setsid` or `xargs`)
counts: `pkill`, `killall`, and a `kill` fed by `pgrep`, `pidof` or `ps | grep`
(the table `KILL_FORMS`). The hook runs the matching `pgrep` and reads the
environment of each process of the calling user it finds: a process is the
session's own when its `CLAUDE_PID` equals the hook's, the session pid
`oom_first.py` reads. Ancestry cannot tell, because a head's background shell
is reparented outside the head's tree yet keeps its `CLAUDE_PID`. A process
with another or no `CLAUDE_PID` makes the hook deny, naming its pid and working
directory and telling the agent to stop only what it started, by the pid it
kept. `kill <pid>`, `kill %n`, `kill -0`, `pgrep` alone, a word only mentioned,
a nested `bash -c`, a command `shlex` cannot parse and a process whose
environment cannot be read pass. It is a tripwire under `CONTRACT.md`, Reviews
('The exception is a **tripwire**'), with the same standing as `resume_cap.py`;
its contract is the forms above. The boundary that stops a non-cooperative
agent is an OS user of its own for each agent. Codex, Antigravity and Grok
heads (which run no hooks), shells nested in a command and the race between
the check and the kill are outside it, as are a `VAR=1` prefix or
`sudo -u user` before the command word.

A sixth hook, `plugins/atelier/hooks/trash_ask.py`, runs before each `Bash`
call and makes the operator confirm each batch `/pc-tidy`'s trash script would
move. A command whose text contains the script's file name `trash_entries.py`
literally is answered `ask`, with the count only (the host cuts a hook's text at
about 2,000 characters; its command display above the question shows every
path), when it is one simple command of at most
4,000 characters, `python3` followed by the script's path, or the script's
path alone, then only literal absolute paths, with no character the shell could
expand or use to join a second command (`#` included) and none that is not
printable; a literal call over 4,000 characters gets `deny`, moving nothing,
since the host replaces a much longer command with "value cannot be shown in
full" and the limit keeps a margin below that cut, and its reason tells
the agent to ask the operator for a shorter list, never to split it on its own;
every other command
containing the name gets `deny` (an expansion, a glob or substitution among the
paths, a redirect, a wrapper, an interpreter option, a nested shell, a second
command or text `shlex` cannot parse). A call without the name gets no answer:
the hook does not find out which file a command would run.
It parses the command with `command_words.py`, the parser `kill_scope.py` uses
too. The
script moves nothing unless it runs under Claude Code (`CLAUDECODE=1`), since
Codex and Antigravity run no hooks and so show no prompt. In a session that
raises no prompts (`claude -p`), the host turns the `ask` into a refusal. The
hook and the script's Claude Code check are a tripwire under `CONTRACT.md`,
Reviews ('The exception is a **tripwire**'), with the same standing as
`resume_cap.py`; their contract is the forms above. A spelling of the script's
name that does not contain it literally (a glob, an escape, quotes or a
substitution inside it), the script under another name and a forged or inherited
`CLAUDECODE` (a Codex or Grok agent started from a Claude session) are outside
it. The boundary that stops a
non-cooperative agent is an OS user of its own for each agent; what the script
itself refuses (an entry not listed, a platform host path, a key store, a
browser profile, an unpushed commit, a mount point) holds for every caller, with
two exceptions it does not check: a bare repository's commits and a key directory
nested below an entry (`backup/.ssh/`).

Only Claude Code runs the hooks; their file, `hooks/claude-hooks.json`, is named
in `.claude-plugin/plugin.json` alone, so Codex and Antigravity do not discover
it. A head running on Codex, Antigravity or Grok is therefore not told of a
contract change; it reads the contract again only at its session start, a
compaction or a resume.

## 4. Deployment View

Nothing runs as a service. The checkout on the operator's machine is the
source: Claude Code and Codex read the contract through links into it,
Antigravity reads split copies under `~/.gemini/config/rules/` refreshed on
each install, and the plugin is copied into each host by the host's own plugin
command, from this checkout (always for Antigravity, via a temporary staged
tree) or from the published GitHub copy. The lane's relay calls run the launcher in `plugins/atelier/bin/` on the git blob id of
`lane/printer.py`, which `lane.js` carries: the launcher finds that file in its plugin root, which is the checkout
when the plugin runs in place, in a sibling version directory of a cache, or in git's objects, and refuses before
any command when none has the id. The launcher relies on the plugin running in place or from a cache with one
directory per version; claude.ai and Cowork refuse a plugin with `bin/`, and neither installs atelier.
Rejected: typing the printer into every call (about 13 KB each, the copy channel that ended lanes), a per-run
install of the printer into scratch, a path the installer links in `~/.local/bin` (it misses an edit in place and a
candidate script and cannot pin the printer to the script), and an MCP tool (the organisation graph refuses a helper
that names one). CI runs on GitHub Actions.

## 5. Crosscutting Concepts

**Trust.** The operator and his agents write the contract and the plugin; a
change to a contract rule lands only with the operator's ruling, and the
[README](../README.md) names the check that protects `main`. The installer is
trusted with the operator's home directory: it creates only the two contract
links and the `probe-run` link in `~/.local/bin`, and their parent directories,
where they are missing; it re-points a contract link whose stored target lies
inside this checkout in one atomic replace, and refuses before touching anything when any of the
three paths holds something else; it writes split Antigravity contract rules
under `~/.gemini/config/rules/atelier-contract-*.md` after pre-validating the
24,000-byte per-rule limit and refusing symlinks or directories at the rules
directory or any contract rule path, removes stale `atelier-contract-*.md`
files and leaves all other user rule files untouched; it writes the
managed-settings copy and, once the drop-in links it, removes the shipped keys
from `~/.claude/settings.json`; and it runs the `claude`, `agy` (against a
temporary staged plugin directory built from this checkout) and `codex` CLIs
with fixed arguments, nothing built from external input. The plugin hosts
(Claude Code, Codex, Antigravity) and Grok, which reads the contract through
its Claude compatibility, are trusted to load what they read. The installer
adds the published GitHub copy by default for Claude Code and Codex (the
operator's own remote), which is trusted likewise. Skills, agents and workflows
run with the permissions the operator gives the host, and this repository adds
no sandbox around them, except that the providers skill starts the Antigravity
reviewer inside a read-only `bwrap` bind, because `agy --sandbox` does not stop
a shell write.
Dependencies are pinned: CI actions and the shared quality workflows by commit
SHA, `uv` and Python by version, test dependencies in `uv.lock`; Dependabot
proposes monthly bumps that are reviewed like any change. No narrower trust
model than the audit skill's default is declared.

**Shipped Claude Code settings.** `scripts/claude-managed.json` is the only
owner of the keys it holds, and `scripts/install_marketplace.py` is the only owner of which
keys that may be. Claude Code reads the managed layer above the user file and
no `/config` write reaches it, so a shipped value is changed here, never
locally. The installer validates the file and writes a copy under
`~/.local/share/marketplace/`; the operator links the copy as a drop-in once,
because `/etc` needs root and the installer never runs `sudo`. A branch switch
or half-finished edit in the checkout therefore never reaches a session. The
managed layer only delivers settings and is no security boundary: its target is
a file the operator owns. The file holds no private repository name or secret
location; those stay in the user file with whatever `/config` writes. Plugin
registration (`enabledPlugins`, `extraKnownMarketplaces`) stays with the
installer's `claude plugin` calls.

**Proof strategy.** Code is proven by static checks, by tests in Node and in
pytest with branch coverage, and by the shared quality gate, which judges the
whole. `.github/workflows/ci.yml` is the owner of the checks and floors;
README, Verify, has the commands to run locally. No coverage measures
`scripts/probe_run.sh`; its tests drive it. The quality repository owns this
exception, which ends when quality's gate measures shell coverage. Documentation is proven
by review.

## 6. Constraints and reasons

- **No copies of the contract.** A rule copied into a repository is owned by
  nobody: the copies drifted by dozens of lines and contradicted current rules,
  and repositories that were never seeded had no code policy at all. One file
  installed on the machine reaches every repository at once and cannot diverge.
- **Generated agents are never edited.** The Markdown source is the only
  owner; the Codex files follow it, and CI fails when they differ.
- **One file per audience.** `HEAD.md` stays apart from `CONTRACT.md` so helpers
  do not carry the head's coordination rules; the contract stays under the
  Codex size limit.

## 7. Not chosen

- Copying the contract into each repository: see section 6. Reopen if a
  host stops reading user-level instructions.
- A committed `.antigravity-plugin/plugin.json` inside `plugins/atelier/`:
  Antigravity reads `<plugin-root>/agents/*.md` natively and silently drops
  agents whose frontmatter carries Claude-only model or tool names, copies
  Claude/Codex-only directories (`lane/`, `workflows/`, `hooks/`, `.codex/`),
  and would require a second committed MCP configuration beside `.mcp.json`.
  Staging a temporary native plugin from the single repository sources keeps
  zero duplicate generated files in git. Reopen if Antigravity lets a plugin
  manifest map non-default agent and MCP sources without dropping translated
  helpers.
- A single-file symlink of `docs/contract/CONTRACT.md` into
  `~/.gemini/config/rules/`: Antigravity caps each rule file at 24,000 bytes
  and silently truncates beyond that limit, whereas `CONTRACT.md` is ~30 KB.
  Splitting on top-level `# ` headings and checking the full UTF-8 byte length
  before writing delivers the entire contract without truncation. Reopen if
  Antigravity raises or removes its per-rule size cap above the contract's
  limit.
- Loading `HEAD.md` through a provider: none loads it by itself. Reopen when a
  host offers a channel for one agent role only.
- A top role that draws its work from weighted moods and tunes the weights by
  its own outcome record. In the agents' reading such a record drifts from the
  operator's wishes toward tidying. Pointers: overnightworks/foreman
  `89c3f5041`, `8218a4d60`. Reopen if the operator's reactions, not its record,
  set the weights.
- A durable graph engine that runs the company's workflows. In the agents'
  reading it is never easier to run than a head with helpers. The operator on
  atelier-2's attempt at role context and process optimisation
  (overnightworks/aco#1080, comment 7200901315):

  > „sind im security theater gelandet vermute ich?“

  Pointer: overnightworks/atelier-2#1523. Reopen when a flow beside the lane
  workflow needs branching or resuming that a script cannot express.
- A runner that reads a session's state from its screen and types into an idle
  seat. In the agents' reading a screen is no liveness signal: its reading
  breaks whenever the screen changes. Pointers: overnightworks/atelier
  `bea9d6a5e`, `67ffa66fd`, `e0b563f56`. Reopen if a provider offers no
  liveness signal but its screen.
- Starting headless sessions without a probe per login first. In the agents'
  reading concurrent starts in one login directory die without an error.
  Pointers: overnightworks/atelier-2#993, #942. Reopen if a provider documents
  concurrent starts per login directory as supported.
- Promoting a role by a measured success threshold. In the agents' reading a
  threshold's sample outlasts the change it judges, so measurement may warn or
  take back, and the operator's reaction judges. Pointer:
  overnightworks/atelier-2#106. Reopen if a trial (a rule change landed on
  probation, `docs/contract/HEAD.md`, Rule changes) reaches the measure it named
  before it began within a few weeks.

## 8. Risks and Technical Debt

- Agents read whatever the checkout holds, so it must be an up-to-date `main`;
  a stale or half-merged checkout silently changes every agent's rules.
- Antigravity reads split contract copies under `~/.gemini/config/rules/`
  rather than a live symlink, so contract changes reach Antigravity only after
  re-running `scripts/install_marketplace.py`; a single top-level `# ` section
  that grows past 24,000 UTF-8 bytes fails the install loud until split.
- Grok depends on another provider's compatibility setting to see the
  contract.
- After an install, a running session keeps the plugin version it loaded,
  the hooks included; the out-of-memory rank reaches it at its next restart.
- The out-of-memory rank is cooperative: an agent can lower its own score
  again, and Docker containers take their score from their container spec.
  Codex, Antigravity and Grok heads are not reached.
- The lane's Codex courier takes its brief from its own transcript under
  `~/.claude/projects/*/*/subagents/workflows/*/agent-*.jsonl`, which a
  workflow script cannot write itself. A host that moves that layout shows as
  the lane returning to the head with "found no brief in its own transcript",
  never as a wrong brief.
