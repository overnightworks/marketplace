# Tests lens

Audit tests against the code policy's "Tests" section (guidance lookup in
`SKILL.md`) and the repository's `AGENTS.md` or `CLAUDE.md` test facts. Judge
whether the suite proves behavior clearly, deterministically and at the right
altitude; passing is not enough.

It judges D1, D3, D4 and D5 of marketplace#576 (labelled in the
checklist) per repository. #576 struck D2, so a flow test running in every browser and
viewport its app has set up is no finding.

Hand-offs: depth.md (Test size shape check), deadweight.md.

Report the count of `patch` sites on this repository's own modules as a lead (no
ratio); each finding records `introduced_by`, its commit.

## Procedure

1. Mode: a change audit inspects changed source and tests; a full audit
   enumerates the suite scope; a named test file is audited against the source
   it covers.
2. Find the test command in `README.md`, `AGENTS.md` or `.github/workflows/`
   and run only the tests covering the scope when current state matters; with
   no documented command, judge from source and say so.
3. Cross-reference source behavior against tests; prefer behavior contracts
   over line-count reasoning.

## Checklist

The code policy owns the rules; each line is what this audit adds.

- Suite shape: before judging single tests, name the suite's layers, what each
  proves, and where a mock stands in for a boundary that a fake or the real
  dependency would prove more cheaply. When the shape makes every behaviour
  expensive (for example, call-count assertions as the main proof), report one
  target-shape finding instead of one finding per test.
- Behavior coverage: every new or changed behavior has a test or an explicit,
  justified reason it cannot. Code with no production caller (frozen or dead),
  or a gap on a branch the trust model or the types rule out, is no coverage
  finding: hand it to `deadweight.md` as a cut.
- Right altitude and assertions (D1: one behaviour, proven once, at the lowest layer that can prove it): pure logic is tested directly; integration
  paths use real entry points without reimplementing production flow; tests
  assert user-visible output, state, errors or contracts, not private details.
- Dependency control: a test in a unit file that needs a live dependency is a
  finding: it belongs in the integration suite (or a separate marker or
  directory where there is no integration split).
- Determinism (D4: wait through one helper or an event, judged by reading, since a poll
  loop or shell probe is no `sleep`): no
  sleeps, wall-clock races, shared mutable state or order dependence.
- Parallel safety: tests run concurrently without shared filesystem,
  environment, port, process or global-state collisions; judge it from the
  source (fixed paths, ports, environment writes, module-level state) when no
  parallel run command is documented.
- Maintainability (D3): repeated scenarios are data-driven or fixture-backed when
  repetition would hide intent; a builder a test file writes privately for a
  contract another test file already builds is a duplication finding.
- Spec traceability: when the repository defines a human-readable requirements
  spec, e2e/acceptance tests declare the requirement ids they prove and
  orphans fail in both directions; e2e tests with no spec scheme get a
  recommendation as a finding. Unit tests stay exempt.
- Joined coverage (quality's `docs/proof.md`, Joined coverage; coverage.py
  only): where no check reads a rule or clause of that section (a check's
  named gaps included), judge it: whether a measured child process is killed
  before its data is saved, whether two runs of unchanged code report the same
  joined total (a `COVERAGE_DEBUG=dataio` pair shows where they part), and
  whether the joining job's named inputs cover every test layer.
- Failure clarity: assertion messages, test names and fixtures make the broken
  behavior easy to identify.

## Test size

One owner for judging whether tests are too large:

- Shape: heavy arrangement, or test:src well above its history: run `depth.md`
  on the module under test.
- Ballast: a module whose test-to-production line ratio is more than twice the
  median ratio of the repository's modules, without behavioral justification.
  Pair module and test by name (`x.py` with `test_x.py`); list the unpaired
  files and leave them out of the median. Near-duplicate test parametrization
  is a quality finding here. A case that runs today's code path again is
  ballast only when it pins no stated behaviour (its name, docstring or a
  requirement) that a plausible regression would break.
- Slowest (D5): name the slowest tests of each layer; examine a unit test over
  one second and a flow test over thirty.
- Cuts: a test that proves a ruled sentence, a spec criterion or a defect
  reference is never cut for length alone; it may merge into a table-driven
  test that proves the same. Judge lines per proven behaviour, not in total: a
  cut that deletes a behaviour's only proof is a loss, not a saving.
- Growth amplification and shared testkits: measure 30-day gross test-per-prod
  additions; above 5x without a matching coverage-floor catch-up is a finding
  naming the driver (overlapping layers where joined coverage does not yet span
  JS/TS, transitional dual-path branches, or mirrored unit+flow tests). Count
  narrowing helpers by shape (non-None/type narrowing on internal values, under
  any name) plus `cast(` calls. Flag test harnesses, log parsers or fake
  clients repeated across sibling repositories so they move into a thin
  `*-testing` package beside the upstream library that owns the contract.
  `quality twins scan` clusters them. A miss proves nothing; a hit is a lead
  to read, and once reading confirms it, it is new code repeating existing
  code, blocking under the code policy. When the scan refuses because a
  sibling clone is behind, follow its `next:` line or add `--offline`.

Severity: `HIGH` missing behavior coverage, live dependencies in pure tests,
known flakiness; `MEDIUM` brittle coupling, unsafe parallelism, unclear
duplicated tests.
