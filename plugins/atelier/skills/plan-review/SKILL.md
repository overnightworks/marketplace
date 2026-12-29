---
name: plan-review
description: Review implementation plans before coding. Use when asked to vet a plan for clarity, scope, acceptance criteria, dependencies, contradictions, or implementability.
---

Review one named plan or design artifact. Judge whether an implementation agent
could execute it without inventing missing decisions.

Start the `atelier:plan-reviewer` subagent to review a plan. Start
`atelier:phase-planner` first when a long objective has no plan yet and needs
decomposing into verified phases.

## Procedure

1. Require the plan as a file path, pasted text, or an issue body
   (`gh issue view <n> --json body --jq .body`).
2. Read the guidance that constrains the plan: the global contract's code policy
   (`~/.claude/CLAUDE.md`, or `~/.codex/AGENTS.md` for Codex), and the
   repository's `AGENTS.md` and `CLAUDE.md` for its facts.
   Skip a file that does not exist and say so.
3. Check the plan against the checklist below.
4. Return a verdict; do not edit unless explicitly asked.

A plan that is a container (epic, roadmap, slice outline) is judged on its
invariants, on its order only where an earlier slice constrains a later one, and
on its next slice in full; a later slice is judged only on its outline line and
is reviewed at its own pull where the contract asks for a plan review. A finding
whose repair would change the next slice or an invariant blocks the container;
any other finding about a later slice becomes one clause on that line's
done-when and does not block.

## Checklist

- Intent: one coherent goal and a clear done state.
- Scope: one plan covers one coherent change, not several independent features.
- Acceptance criteria: each criterion is objective and verifiable.
- Specificity: vague words do not hide decisions an implementer must make.
- Dependencies: referenced files, APIs, decisions, or prior work exist. Verify
  with `git grep`/`git ls-files` for files and symbols, `gh issue view <n>` or
  `gh pr view <n>` for items and pull requests; name any you could not check.
- Architecture fit: the plan respects current boundaries or explicitly proposes
  a justified boundary change; check cross-repository ownership too and flag
  app-local glue that belongs in a shared upstream library.
- Reuse before invent: every new owner the plan creates (enum member, field,
  module, format, mechanism) is justified against a search for an existing one.
  An existing contract that already owns the concept means reuse or
  extend it, not add a parallel one; a new boundary needs a stated reason no
  existing owner can honestly hold it. Flag the same concept (status, token,
  capability, link) modeled twice, not only duplicated guidance. Search the
  fleet with `quality twins find` / `diff`.
  A miss proves nothing; a hit is a lead to read, and once reading confirms
  it, it is new code repeating existing code (blocking). A refusal for a
  sibling clone that is behind: follow its `next:` line or add `--offline`.
- Standards and libraries: prefer an existing standard or maintained library
  over a hand-rolled equivalent unless a named reason rejects it.
- Value: the body answers the pull question of the user-level contract (its
  long-term gain worth its lifetime cost, no other layer or tool covers it
  better, not an architecture symptom); a plan that drives a component past its
  declared sentences toward completeness is REVISE. A plan that violates an
  applicable fleet standard's adoption requirements without a ruled deviation is
  REVISE.
- Provider neutrality: provider-specific detail (flags, file formats, launch
  mechanics) lives behind the adapter boundary; the concept and contract layer
  stays neutral. Flag any provider baked into the neutral contract layer.
- Verification: tests, static checks, manual checks, or review gates prove the
  requested behavior, with each behaviour proven at one fitting layer (pure
  logic as data-driven unit tests, user flows once in E2E — flag redundant
  mirror tests). For a material-risk plan (as the user-level contract
  defines it; if none exists, say so and judge it as a public contract,
  persistent data, secrets, money, security, or irreversibility), the first gate needs a scenario matrix built from the plan's ruled
  sentences (see "Scenario matrix" in the explorative-testing skill) — flag
  its absence as a gap.
- Gate loosening: a plan that changes an import contract,
  `quality/baseline.toml` or `quality/config.toml` names each loosening line
  `quality / verdict` will print, or says it prints none (quality's
  `docs/rules.md`, "The import contracts only tighten" and "The baseline only
  falls"; `docs/gate.md`, "Declared loosenings"), and for each line the
  operator's ruling or the open card that asks for it; else REVISE. For an import
  contract change that quality's `docs/gate.md` (`VERDICT-112`) leaves to a
  repository's head, the head's decision on the item stands in for the ruling,
  and the plan also names each import newly allowed and each new ignored import.
  A new ignored import that `docs/gate.md` keeps with the operator needs his
  ruling even when the verdict prints no line for it.
- Deletion/simplification: the plan names what can be removed or simplified when
  the work lands. A migration's second path sits behind one adapter with its
  exit named; a new optional field is justified against a phase or sum type.

## Verdict

End with exactly one block:

```text
VERDICT: PASS
REASON: <one line>
```

```text
VERDICT: REVISE
REASON: <one line>
DEMANDS:
- <specific required change>
```

```text
VERDICT: KILL
REASON: <one paragraph>
```

Use `PASS` only when the plan is ready to implement. Use `REVISE` for concrete
fixable gaps. Use `KILL` when the intent, approach, or architecture is wrong.
