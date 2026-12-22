---
name: providers
description: Start a Codex, Grok or Antigravity (`agy`) agent from Bash as a head. Use before running `codex exec`, `codex`, `grok` or `agy` yourself outside the lane workflow, and whenever a sandbox, a linked worktree or its gitdir blocks a commit, fetch or merge.
---

# Starting Codex, Grok and Antigravity from a head

This skill owns the command lines, sandbox modes and output capture for the CLI
versions below. The lane workflow's own Codex gate is not covered here. Never
read auth files. `$WT` is the agent's worktree, `$BRIEF` its brief, `$OUT` its
output file; `$BRIEF` and `$OUT` are absolute paths, because Grok resolves a
relative `--prompt-file` against `--cwd`.

Every `$BRIEF` a head writes for Codex, Grok or Antigravity opens with the delegated line
the global contract gives (`docs/contract/CONTRACT.md`, "Head or helper"), so the
agent does not take itself for a head and run the session-start routine.

## Version check and smoke check

Proven with codex-cli 0.163.0, grok 1.0.60 and agy 1.5.31; read the installed
versions with `codex --version`, `grok --version` and `agy --version`. On any other version, run the smoke
check before relying on a command; do not guess. Create the scratch repo with
its linked worktree outside `/tmp` and the profile's default-writable paths, for
example under `~/.cache`; under `/tmp` a write to `<commondir>/hooks` succeeds
and the check misleads. A writer setup must commit and merge an already-fetched
`origin/<trunk>`, must fail to write `<commondir>/config` and
`<commondir>/hooks`, and must fail `git ls-remote <network remote> HEAD`. Test a
write (`: >> <commondir>/config`), not a `touch` of the existing file: under
Grok `touch` exits 0 on a sound writer. A local bare origin proves only gitdir
and refs writes, not network. A reviewer's smoke check is only that a write
to a tracked file in the worktree fails; it needs no commit, merge or network test.

## Codex reviewer (read-only)

Model and effort come from the head contract's section "Model routing"
(`docs/contract/HEAD.md`) if installed (the row for the work, the Codex column;
the effort the cell gives); otherwise use the operator's stated model and effort, or
ask. Never guess. `$MODEL` and `$EFFORT` below are those values.

```bash
codex exec -s read-only -C "$WT" -m "$MODEL" -c model_reasoning_effort="$EFFORT" \
  -o "$OUT" - < "$BRIEF"
```

The prompt comes on stdin from `$BRIEF`; the answer lands in `$OUT`. Run it in
the foreground, or detached with its exit status written to a marker file as
`codexReview` in `plugins/atelier/lane/review.js` does. A reviewer never gets
the writer's permission profile.

A read-only reviewer runs no tests: `uv` cannot write its cache lock on the
read-only filesystem, and a `.venv` fallback can stall. Its brief says "do not
run tests"; its verdict is a reading review that the builder's targeted run and
CI complete.

The sandbox has no network and cannot write, `/tmp` included: `$BRIEF` carries
the item body, the diff range and the verification evidence (commands, exit
codes, proving lines, CI state) inline, and says that a command the sandbox
cannot run is reported as not verified, never as a blocking finding.

## Codex writer in a linked worktree

Since Codex 0.158, a linked worktree's gitdir is read-only under
`-s workspace-write`, even inside `writable_roots`. Use a permission profile that
names the gitdir explicitly instead:

```bash
GITDIR=$(git -C "$WT" rev-parse --absolute-git-dir)
COMMONDIR=$(git -C "$WT" rev-parse --path-format=absolute --git-common-dir)
codex exec -C "$WT" \
  -c 'default_permissions="lane"' \
  -c 'permissions.lane.extends=":workspace"' \
  -c "permissions.lane.filesystem={\"$GITDIR\"=\"write\",\"$COMMONDIR/objects\"=\"write\",\"$COMMONDIR/refs\"=\"write\",\"$COMMONDIR/logs\"=\"write\"}" \
  ...
```

The writer's tail has no `-s` (the profile is the sandbox), then
`-m "$MODEL"`, `-c model_reasoning_effort="$EFFORT"`, `-o "$OUT"` and the prompt
on stdin, as in the reviewer line.

- The filesystem table must be one inline-TOML value: a dotted `-c` key splits on
  the dots inside `.git` paths and fails with "must be absolute".
- The writer sandbox has no network: `git ls-remote https://...` fails with
  "Could not resolve host", so `git fetch` and `git push` against a network
  remote fail. The head fetches outside the sandbox before starting the writer
  and pushes after it; the writer merges the already-present `origin/<trunk>`
  (a plain `git merge origin/<trunk>`).
- Commit and merge work. Writes to `<commondir>/config`, `<commondir>/hooks` and
  new files in the common-dir root fail.
- `git branch -D` and `git pack-refs` fail (they need
  `<commondir>/packed-refs.lock`); branch cleanup stays with the head.

## Grok read-only run

This run supplies facts or execution evidence to an eligible reviewer; it does not issue a review or gate verdict.

```bash
grok --cwd "$WT" --sandbox read-only --always-approve -m grok-4.6 --effort "$EFFORT" \
  --output-format json --max-turns 40 --prompt-file "$BRIEF" > "$OUT" 2> "$OUT.err"
jq -r .text "$OUT"
```

- Always pass `--effort`: `~/.grok/config.toml` defaults to `xhigh` and
  `permission_mode = "always-approve"`. `grok --help` lists no valid values for
  `--effort` (alias `--reasoning-effort`), so the values are unverified: take the
  level from `docs/contract/HEAD.md`'s "Model routing" table if installed, default
  `high`.
- `--sandbox` takes a profile name (`grok --help` shows a free-form `<PROFILE>`);
  `read-only` and `workspace` are unverified as built-ins beyond the smoke check
  above, so run that check before relying on either.
- `--json-schema '<schema>'` works and implies json output.
- A helper does not print `Contract loaded.`; a `.text` that carries the line
  is reported to the head. Inspect the reported evidence, not just the first
  line.

## Grok writer in a linked worktree

The built-in `--sandbox workspace` cannot commit: it denies `index.lock` in
`<commondir>/worktrees/<name>`. Use a custom profile in `<wt>/.grok/sandbox.toml`
(untracked; a builder must not commit it):

```toml
[profiles.worktree-writer]
extends = "workspace"
restrict_network = true
read_write = ["<commondir>/objects", "<commondir>/refs", "<commondir>/logs", "<commondir>/worktrees/<name>"]
```

`<name>` is the basename of `$GITDIR`, not of the worktree directory.

Run with `--sandbox worktree-writer`, the read-only command's other flags and a higher
`--max-turns`. Append, `git add` and `git commit` work; writing
`<commondir>/hooks` fails. Like the Codex writer, the Grok writer has no network
(`restrict_network = true`): `git ls-remote https://...` fails with "Could not
resolve host". The head fetches before starting the writer and pushes after it;
the writer merges the already-present `origin/<trunk>`.

## Antigravity reviewer (read-only)

Proven with agy 1.5.31; the installed version moves between days, so on any other
version rerun the smoke check: the command below must make a shell write to a
tracked file and to `<gitdir>/config` fail, return a schema-valid verdict and
leave the scratch repository clean. Model from the head contract's "Model
routing" section (the Antigravity column; today `gemini-4-neon-high`, where the
effort is part of the model id, `agy models` lists them). `$WT` is the tree
under review: agy has no working-directory flag, so the command runs from it.
`$SCHEMA` is a JSON schema file for the verdict. `$AGY_DIR` is the `.gemini`
directory in the home directory; it holds agy's home (`antigravity-cli/brain/`
and `conversations/`). `$SETTINGS` is a session settings file.

```bash
printf '%s\n' '{"permissions":{"allow":[],"deny":["read_url(*)","mcp(*)"]}}' > "$SETTINGS"
cd "$WT" && bwrap --ro-bind / / --dev-bind /dev /dev --bind "$AGY_DIR" "$AGY_DIR" \
  agy -p "$(cat "$BRIEF")" --model "$MODEL" --mode plan --sandbox \
  --settings "$SETTINGS" --output-format json --json-schema "$SCHEMA" \
  > "$OUT" 2> "$OUT.err"
```

- `--sandbox` and `--mode plan` do not stop a shell write: `: >> <tracked file>`,
  `: >> <gitdir>/config` and `echo x > newfile` all exit 0 and create the file.
  The `bwrap` bind is the control: under it the same three commands fail with a
  read-only filesystem error and agy still reaches its model. Only `$AGY_DIR`
  is writable; `--tmpfs /tmp` hides the schema and scratch files, so do not add
  it.
- The prompt is an argument (`-p "$(cat "$BRIEF")"`, at most 128 KiB, the
  kernel's limit for one argument); stdin is ignored when `-p` has a value, and
  `-p` before another flag swallows the flag. There is no `--agent
  code-reviewer` (`unknown agent`, no custom agents exist), so `$BRIEF` carries
  the delegated line and the body of `plugins/atelier/agents/code-reviewer.md`
  inline, and the diff.
- The session settings file replaces nothing the operator allows, it adds a
  deny: a denied MCP call returns a tool error to the model and the run
  continues. A tool the headless mode would have to prompt for and no rule
  covers (an unlisted MCP server, `read_file` outside the working directory) is
  auto-denied and ends the run: exit 0, status `SUCCESS`, no
  `structured_output`, the tool in `denied_actions`, one stderr line.
- The JSON envelope is printed once, at the end; a text run prints nothing while
  working. `--output-format stream-json` prints one `step_update` line per step,
  then a `result` line. `--print-timeout 5s` returns exit 3 with status `ERROR`
  and a partial envelope; a TERM (such as `timeout`) returns status `ERROR`,
  error `interrupted` and still prints the envelope. A cold run takes 20 to 90
  seconds under load.
- `--json-schema` needs `--output-format json` or `stream-json`. Read
  `structured_output`, never `response`.

**Judge rule (fail closed):** only a run with exit 0, status `SUCCESS`, no
`denied_actions` and a non-empty `structured_output` that the head has checked
against `$SCHEMA` (for example with `check-jsonschema`) counts; nothing shown
says agy rejects an invalid one itself. Anything else (error status, timeout,
refusal, denial, empty answer) is a failed step.

**Cleanup by conversation id**, never an age sweep (the agy home also holds the
operator's own conversations): take `conversation_id` from the envelope and
clean only when it is a non-empty UUID; an `ERROR` envelope from an early failure
carries `""`, and with it the removal below would delete every transcript, so
skip the cleanup then. Then `agy conversations clean --yes <id>` and
`rm -rf "$AGY_DIR/antigravity-cli/brain/<id>"`. `clean` removes the conversation
database but leaves its `brain/<id>` directory (transcripts); the removal by id
finishes it. Run `agy conversations clean --dry-run <id>` first.

**Named risks**

- Egress stays open: `--sandbox` and the bind do not block the network. No
  network guard is built; `$BRIEF` carries no secrets.
- The bind makes all of `$AGY_DIR` writable, not only `antigravity-cli/`, so the
  seat can write any other agy state kept there. That includes agy's own
  `settings.json` in `antigravity-cli/` (the operator's permission allow rules),
  so a prompt-injected seat could widen its permissions for later runs.
- Each run adds a conversation to the agy home (197 conversations and 467.8 MB
  at 1.5.30, the operator's own included) until cleaned.
- A run costs about 30,000 tokens and moved the Gemini weekly quota by under one
  percentage point over about 15 runs; `agy usage` shows it.
- `search_web` stays open under the deny list and returned live web content in
  the probe runs; it is a second egress path.
- A URL read is not a tool in agy 1.5.30's toolset (`search_web` is), so
  `read_url(*)` in the deny list is untested.

## Waiting, capturing, judging

- Judge completion by the process exit status (or an exit-status marker file
  written after the command, as `codexReview` does), never by the output file
  existing.
- Codex: capture the answer with `-o <out>`. Grok: `jq -r .text "$OUT"`.
- A Grok failure exits 1 with a JSON error on stdout (stderr repeats it).
- Judge the exit status first, then the answer; a zero exit with an empty answer
  is a failed step.
- `$OUT` holds the full report: `$BRIEF` asks for the verdict and one line per
  finding first, the head reads only that part and forwards `$OUT` by path; a
  `--json-schema` answer is read whole.

## Named risks

- Both writer setups make `<commondir>/refs` writable, so a builder can move any
  local branch, including `main` and `refs/aco/state`. Run landing and claim
  checks outside the sandbox.
- Grok's `workspace` and `read-only` profiles can write `~/.grok`, and the custom
  profile file sits in the worktree, so a sandboxed Grok can edit the profile its
  next run reads.
- `--always-approve` makes the sandbox Grok's only control.

## Unproven

- `--permission-mode default` overriding the config in headless mode (it appeared
  not to).
- `--effort high` on grok-4.6 (the default this skill gives).
- `~/.grok/sandbox.toml` as the profile home.
- `aco` commands from inside either sandbox.
- agy: usage-limit and auth-failure shapes of the envelope.
- agy: whether the seat follows the inlined `code-reviewer` rules as a named
  agent would.
- agy: plan files (`implementation_plan.md` under `brain/<id>`) appeared in agy
  1.5.25 and did not in 1.5.30's plan-mode runs here; whether `brain/<id>`
  removal covers every file a run leaves.
- agy: that `$AGY_DIR` is the only path agy writes; a run that needs another
  fails loud under the bind.
