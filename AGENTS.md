# marketplace

## Commands

- `python3 scripts/sync_agents.py`: regenerates `plugins/atelier/.codex/agents/` from `plugins/atelier/agents/`; add `--check` to fail on a difference.
- `python3 scripts/check_skills.py`: validates the skills.
- `python3 scripts/check_references.py [CHECKOUT]`: fails on a reference to a contract section or sentence that no longer resolves; run it over a dependent checkout before a contract change lands.
- `node scripts/build_lane.mjs`: regenerates `plugins/atelier/workflows/lane.js` and `plugins/atelier/lane/baked.js` from the other sources in `plugins/atelier/lane/`; add `--check` to fail on a difference.
- `node scripts/check_workflow_meta.mjs plugins/*/workflows/*.js`: validates the workflow metadata.
- `python3 scripts/organisation_graph.py`: checks that every role file and workflow file names a starter that resolves, and that an `agent` in `.claude/settings.json` names a session role, that no helper names a tool of a server the plugin registers and no session role names one by wildcard, that each plugin role a workflow starts by `agentType`, always a string literal, has a file, that every role's `starter` names exactly the workflows that start it by `agentType`, and prints the organisation graph as JSON on stdout; it prints nothing and exits 1 on a refusal. `--root` reads another tree.
- `uv run --locked --no-build pyright`: type-checks in strict mode every Python file outside hidden folders and `node_modules`, as `[tool.pyright]` in `pyproject.toml` sets it.
- `python3 scripts/install_marketplace.py`: installs or updates the plugin and the contract on this machine; precondition: no Codex job runs. `--from-checkout` installs this checkout, which a lane started from a checkout needs.

## Rules

- Never edit `plugins/atelier/.codex/agents/`; change the Markdown in `plugins/atelier/agents/` and run `sync_agents.py`.
- Never edit `plugins/atelier/workflows/lane.js` or `plugins/atelier/lane/baked.js`; change the other sources in `plugins/atelier/lane/` and run `build_lane.mjs`.

## Owners

- The operator owns `docs/contract/`.

## Documents

- `README.md`: read when you install, update or verify the plugin or look for where its parts live.
- `docs/ARCHITECTURE.md`: read when you need to know where agent guidance lives and why it is never copied.
- `docs/VISION.md`: read when you need to know what this repository is for and is not.
- `docs/standards.md`: read when you need to find which fleet standards cover a repository.
- `docs/contract/CONTRACT.md`: read when you need the contract and code policy every agent follows.
- `docs/contract/HEAD.md`: read when you are the head, for the coordination only the head reads.
- `docs/contract/OPERATORS.md`: read when you change the fleet, a rule or a process, for the operator's bounds.
