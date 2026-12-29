# lane

Reference for a head that starts or resumes the `lane` workflow. The workflow
takes one claimed lane to ready-to-land, and lands it only in the landing run the head
starts after its look (`land`, below); the result lists `requiredHeadActions`.

## What it runs

1. Build: a builder runs the brief and answers with `reuse`, a required
   string: the owner it extended (module and function), or the search it ran and
   why nothing found fits, and `body`, the proof text of the pull request body
   (what it verified and how). The first review receives the `reuse` text with
   the instruction to judge it; a run started with `tip` or with `pr` and `tip`
   has none and says so to the reviewer. The builder pushes the branch and opens
   no pull request, though a repository's build RULES say to: the lane opens it
   after the review approves (the open step, below). Until then the lane quotes `body` to every
   reviewer, the courier's brief and the fixer in place of the pull request
   body, and a fixer whose fix changes the proof returns an amended `body`, which the lane posts; a
   run with no builder `body` quotes a pointer to the lane record. An answer
   without a `tip` ends like a builder without a result (checkpoint, below).
2. Review: a fresh Claude reviewer (model and effort from `defaultRouting`). A
   material lane adds a Codex final gate, or an Antigravity or Claude gate through `routing.gate`. One normal lane in
   ten, the one whose item number is divisible by ten, gets the gate once, after its review approved
   a tip and before the tester and CI start: it reads the whole lane (`git diff origin/main...HEAD`,
   also on a run started with `deltaFrom`) on its own, in the round of that approval, so every
   blocking finding of the look is one the review let through and counts under `gate` with risk
   `normal` and no miss. Its findings go to a fix round and the gate re-checks them, as on a
   material lane; the gate is not repeated after later fixes. A gate Codex refuses for its model
   runs the opus/high stand-in in the same round and its verdict counts as the look's (see Routing
   defaults). The look is a measurement: one that ends without a verdict (the courier's `limited`,
   `hung`, `brief-mismatch`, `no-brief-record` or `failed`) or whose `routing.gate` is on the
   builder's provider is skipped, the lane goes on, the history holds no gate entry, and the record
   shows `gate none`. A re-check owed after a REVISE is never skipped.
   A Claude reviewer that fails is started once more; only a second failure ends the round, with
   both texts in the reason. The first review is told that a tester drives the lane's `e2e` text
   (quoted, cut at `TESTER_DRIVE_LIMIT` characters) after it: a proof only that drive produces is
   not a finding at review and is named "left to the tester", and a line neither the diff nor that
   drive proves stays blocking; later rounds do not repeat it. With `e2eNone` the brief instead quotes
   that reason, says no tester drives this lane and CI and the review are its proof, and makes a changed
   command or entry point blocking.
3. Fix: fresh fixers answer evidence-bearing findings; whoever raised a finding
   re-checks the delta. A review that passes with in-place follow-ups open (the
   reviewer's or gate's `inPlace` true, or named in `foldIn`) starts one
   follow-up batch per run, when the review and total budgets allow it: a fixer
   resolves them, asked for no merge of main, and the review re-checks the delta
   (the gate too on a material lane when a fold-in came from the gate or the fix
   touched production). A follow-up the fixer declines, one the re-check raises
   and one left by a spent budget stay in `followups` for the head.
4. Test and CI run side by side: the explorative end-to-end test and the CI of
   the pull request. A red CI is fixed at once while the tester runs on, so the tester
   never measures the lane worktree: it adds a detached worktree of its own at the tip beside it
   (`git worktree add --detach`), builds its environment there with the repository's sync command, and
   removes it after its step. It measures nothing and returns a `refusal` when that tree's
   `git status --porcelain` prints anything or its HEAD is not the tip, checked at its start and
   again right before it reports, and it reports `testedTip`;
   a refusal, or a `testedTip` other than the tip, ends the run `failed` at `test`. A PASS or FAIL
   without `testedTip` is unusable. The lane itself removes the tester's trees after every tester step, a null
   answer and the fallback included, and a failed removal stops the run. A tester
   round after a fix is a delta re-check: it gets the fix range and the findings it
   raised; on a lane without material risk whose fix range holds no merge commit
   it drives those findings, what the changed files can have changed and the main
   flow once, and returns only what it drove, while the earlier round's entry
   keeps its cells at its tip; every other round after a fix drives the real flow
   in full. It marks a new finding as the
   contract's Reviews does, against the lane's whole diff rather than the fix
   range. The order is review, tester, CI: the review proves what the
   diff shows, the tester proves what only the drive shows, CI proves the checks.
   With `e2eAfterCi` the order is review, CI, tester: the tester starts only after
   the CI watcher and the CI read found the tip clear (green, or the merge door
   accepts the red), and its brief names the finished CI and the check listing
   it may read once; a red, shared-red or door-refused read starts no tester
   (the fix round or the stop is as without the flag, and the tester starts on
   the first clear read of a later tip), and a watcher that ends with a problem or
   unreachable, or a pending read that ends the run (the pending rule below), stops
   with no tester.
   With `e2eNone` no tester starts, also not after a fix: the lane ends ready-to-land on a clear CI and an
   approving review, and its record says `test none`. After every scope check a lane with `e2eNone` whose
   `touched_surfaces` is not empty stops awaiting-head with "new run with pr, tip and e2e" (a person drives a
   changed surface); an unknown count (`touched_surfaces` absent) does not stop it.
   No run ends while its tester runs: an early stop first waits for the tester,
   records a usable verdict and carries its findings in `testerAtStop`. Every stop
   carries there the findings of a failed tester that no fix batch took. A tester
   without a usable result (an error, no verdict, a load wait) is named in the
   run's `reason`.

The builder and every fixer run the targeted tests of their change and the fast
static checks the repository names after the last merge of the default branch;
the quality gate and the end-to-end tests run in CI.

The lane needs a repository that coordinates with aco, after the head ran
`aco start <item>` (worktree, branch and claim exist).

## Surfaces

In a repository that declares `surface_paths` in `.aco/board.toml`, the scope check relays how many paths
`aco brief <item> --json` lists under `touched_surfaces`; a key aco does not print is unknown, not "no surface".
The design skill is advice and never blocks a landing:

- The builder, and a fixer carrying `fixFirst` or `foldIn` before the first scope check, are told to check
  after each commit whether `touched_surfaces` lists a path and to load `atelier:design-interface` once it does.
  Every later fixer is told directly while the count is above 0; a count of 0 or unknown tells nobody.
- While the count is above 0 at its start, the tester captures each changed view in a real browser after it has
  judged its cells, and reports `design`: `capture` is `captured`, `test-only` or `gap` (with a note), and each
  observation becomes a follow-up with `inPlace: false` and stage `test`, which no fixer is given.

## Required args

- `item`: the GitHub issue number of the work item. The lane carries only issue
  items; an issue-less claim runs by hand.
- `worktree`: the lane's isolated worktree path.
- `branch`: the lane branch. Before any agent works, the lane reads through
  its relay that `worktree` exists with `branch` checked out, and otherwise
  fails at stage `input` naming both values and what it found.
- `contract`: the item's ruled sentences every reviewer and the tester judge
  against.
- `e2e`: what the explorative tester drives through the real entry point. Required unless `e2eNone` is set.
- `scratch`: a directory for briefs, Codex output and test evidence.
- The script itself: `lane.js` carries a build mark (`LANE_BUILD`) that
  `scripts/build_lane.mjs` derives from `plugins/atelier/lane/`. In its first relay step the lane reads the mark
  of the installed plugin's `workflows/lane.js` (found through `installed_plugins.json`, which Claude Code keeps
  under `CLAUDE_CONFIG_DIR` or `~/.claude`, and read only when it resolves beneath `CLAUDE_CONFIG_DIR/plugins`: a path or symlink that leads outside reads as unreadable), and when the marks differ or that file cannot be read it fails at stage
  `input`, naming both builds and the installed file's absolute path, and says the step that works in a running session: copy that file into the session's scratchpad (the Workflow tool refuses a `scriptPath` elsewhere outside the working directory, and the file is too large to pass inline) and start it with `scriptPath` and the same arguments. A copy pinned right after an
  install passes. A run resumed with `resumeFromRunId` keeps the script it began with and replays the mark its first
  run read, so a stale script resumed this way passes; start a fresh run from the installed file to leave a stale build. A script older than this check
  carries no such check, so after every plugin update a head starts a copy of the installed file, the scratchpad-copy step above.
- `build` (a builder brief) starts a new lane; `tip` alone (the branch's head
  sha) continues a lane whose pull request is not open yet, and the open step
  adopts a pull request that exists for the branch; `pr` and `tip` (an open pull
  request and its head sha) start a new run on an open pull request. Pass one of
  the three.

## Optional args

- `risk`: `"normal"` (default) or `"material"`, which adds a Codex final gate (`gate` in `routing` may name Antigravity or the Opus stand-in instead).
- `reviewer`: `"claude"` (default) or `"codex"`, which routes the review to Codex
  (model and effort from `defaultRouting`).
- `routing`: none by default. Per-role overrides `{role: {model, effort}}` of the
  routing table (`lane/choice.js`), for `build`, `fix`, `rework`, `test`, `review`,
  `gate`, `mechanical` and `copy` (the agent that reads a relay line again after
  an unreadable copy).
- `operatorWord`: none by default. A non-empty string, the operator's words as
  the item quotes them. With it, a `routing` override may name a Claude role
  at `xhigh` or `max` and the model `fable`, and the per-model effort cap does
  not apply; the efforts each provider accepts are `LANE_PROVIDER_EFFORTS` and
  `OPERATOR_WORD_PROVIDER_EFFORTS` in `lane/choice.js`, and a Codex role stays at `low`, `medium` or `high`. Provider
  separation, reviewer independence and the stand-in rule hold as without it.
  Before any builder or reviewer starts, the branch step reads the item body and
  checks that the word equals the whole text between one pair of quotation
  marks (`"…"`, `„…“` or `“…”`, whitespace runs folded), so pass the full
  quote, not a run from inside a longer one; a body that does not hold it, or a
  printer that refuses the word because its arguments differ from the lane's
  (see the CRC of the arguments below) twice, ends the lane `failed` at `input`. The
  check proves the item holds the word, not who said it. The result carries
  `operatorWord`, and its `requiredHeadActions` tell the head to quote it with
  its source in the pull request body before landing; the record
  holds no quote.
- `repo`: none by default; every `gh` call then targets the worktree's own
  repository. Pass `owner/name` when the head runs elsewhere.
- `productionPaths`: none by default; every changed path then counts as production except tests (a `tests/`
  or `test/` directory, `test_*`, `*_test.*`, `*.test.*`) and documentation (a file in a `docs/` directory, or named `README` or `CHANGELOG`, with the extension `.md`, `.rst`,
  `.txt` or none), except `*.spec.md` files and the files under `docs/contract/`, which count as production; every other Markdown file, a prompt, skill, spec or contract, counts as production.
  Pass path prefixes to name production instead. A change to a production path re-opens the gate on a material
  lane and re-runs the end-to-end test. A material lane whose tip holds commits past its gate's last tip names that range in `requiredHeadActions`.
- `ledgers`: none by default. Files whose merge conflicts keep both sides, main's lines first.
- `generated`: `{}`. A map from a generated file's path to the command that
  regenerates it; a merge conflict confined to such files and ledgers is resolved
  by running the command on the merged tree and staging the path (the command need
  not stage it), not escalated; the sync aborts only when the command fails or the
  path stays unmerged after `git add`. A conflict that
  reaches any other file goes to a fixer (see the sync conflict below). Every
  entry needs a CI check that fails when the file is stale.
- `budgets`: `B` in `lane/run.js` holds the defaults, the fix rounds per phase and
  in total; a partial object overrides single keys.
- `deltaFrom`: none. A sha; review only the commits since it, after the head
  settled an awaiting-head result. Without it, a new run with `pr` and `tip` and
  `fixFirst` or `foldIn` reviews the whole lane, with the gate on a material lane.
  With `pr`, a `deltaFrom` equal to `tip` and neither `fixFirst` nor `foldIn` is the
  [pull run](#pull-run); without `pr` it fails at stage `input` before any agent
  runs. With `fixFirst` or `foldIn` the review reads only the fixer's commits, or the
  whole lane when the fixer commits nothing.
  Follow-ups after a ready-to-land run are fixed cheaply this way: a new run with
  `pr`, `tip`, `deltaFrom` = `tip` and `fixFirst` or `foldIn`, whose review covers
  only the fixer's commits. Otherwise drop it for a full review, or name the commit
  before the commits no reviewer has seen.
  A head that settled a blocking finding in the item body or the pull request body,
  with the tip unchanged, starts a new run with `pr`, `tip`, `deltaFrom` = `tip`,
  `fixFirst` holding the finding and `answers` holding its sentence: the fixer
  names the body in `outside` and commits nothing, and every reviewer of the round
  re-checks the whole unchanged tip against both bodies, read live. A run
  `escalated` at `fix` from a blocked fixer carries this as `resume` (`pr` once open,
  `fixFirst` holding only the findings the fixer did not report fixed or already met,
  and the `deltaFrom` its round started from with the head's own `answers`) and asks for
  the branch's current head as `tip`; its actions name the body-settled run above for a
  finding the head settles instead. A fixer at an unchanged tip whose every carried finding
  is met at the tip (a `resolved` entry with evidence, or a removal that carried no diff)
  or settled in a body goes on to review, mixed or not (the tester's findings of an
  earlier tip have their own case under `resolved` below). Drop
  `deltaFrom` for a full review when the first review stopped early (limit,
  failure, architectural) or the body change adds requirements.
- `answers`: none. What those commits answer, or the head's sentence on a finding
  settled in a body. Without `deltaFrom` the first review reads them beside the whole
  lane, so a run that resumes the whole lane still tells its reviewers what its commits answer.
- `fixFirst`: none. `Finding[]`, blocking findings a fresh fixer answers before
  anything else. A `Finding` is `{ where, kind, text, rule, evidence }`, all
  strings: `where` starts with the path of the file (then `:LINE`, a comma, a
  space and text, or a parenthesis may follow; a `where` without a leading path,
  such as a CI check name, is judged by the fixer's whole commit range), `kind`
  is `defect`, `test-gap`, `docs` or `claim` (any remark about the claim, which aco's scope check decides), `rule` the rule it breaks, `text` and
  `evidence` what is wrong and how it shows; `testDraft` (a path) is optional.
  A finding the item body or the pull request body answers, settled by the head,
  is passed here with `deltaFrom` = `tip` and `answers`; the fixer names the body
  in `outside` and commits nothing.
- `foldIn`: none. `Followup[]`, follow-ups for that fixer, each handed over
  whatever its owner or wording; naming one here counts as in place, and given
  alone it still starts the fixer. A
  `Followup` is `{ where, text, owner }`, all non-empty strings: `where` the
  place, `text` what to do, `owner` the owning item `#n` or `distributor`; its
  `inPlace` boolean is optional here, since naming it already says so. A
  follow-up has an optional `stage` (`review`, `gate`, `ci` or `test`), the stage
  that raised it; every follow-up the lane reports carries it. A round that fixes
  only fold-ins counts as a fix round under the first of their stages in that
  order, and under the stage it would count under without one when none names a stage.
  The fixer may answer `declined: [{ foldIn, reason }]` for a fold-in that does not
  meet `IN_PLACE_RULE`: it is not folded in, stays in `followups` with its
  `declined` reason and is handed to no later fixer, and a fixer that changes nothing
  with every fold-in satisfied or declined is accepted. A fold-in a body or comment
  answers goes in `outside: [{ foldIn, where }]`, `foldIn` its number in the list
  (as in `resolved` and `declined`) and `where` the body section or comment URL. A round without blocking
  findings asks the fixer for no merge of main; its review range
  reads "It answers these follow-ups:". A fixer of such a round that returns no
  result or is blocked carries `foldIn` and `deltaFrom` in `resume`.
- `experiment`: none. A tag of 1 to 40 lowercase letters, digits or hyphens,
  written to the record as `experiment`.
- `recut`: false. Pass `true` on the first run after a re-cut or a redone landing
  (the claim's first run after it, or the first lane of a redone landing); the record
  states `recut` true there and false otherwise. A value that is not a boolean is refused at input.

- `land`: unset. `true` starts the landing run: the head's approval of the tip it looked at, given as `pr` and `tip` (the full 40-digit sha) beside the same `item`, `worktree`, `branch`, `contract`, `e2e` or `e2eNone`, `scratch` and `repo` as before; `build`, `fixFirst`, `foldIn`, `deltaFrom` and `answers` are refused at input, as is a `land` that is not `true`. The run syncs nothing, starts no builder, fixer, reviewer or tester, begins no run on the claim and stores no record. It passes `tip` unchanged to `aco land <pr> --head <tip>`, so aco's pin refuses a pull request whose head is any other commit, and a refusal ends `awaiting-head` at `land` with aco's sentence and `resume` the same landing run, or the [pull run](#pull-run) after `is not mergeable (dirty)`. Its `land` and `aftermath` steps run in the primary checkout, its `checkout` step in `scratch`, and no step in the worktree after the merge: the first landing run reads the checkout from the worktree before the merge and keeps it beside aco's output, and a later landing run takes it from there, so aco's removal of the merged worktree stops nothing; the `land` step reads the kept output of this landing (under `scratch`, by `pr` and `tip`), or else starts `aco land` once, detached, and waits for it up to 570 seconds; a landing still running then ends `awaiting-head` and a later landing run reads what it ended with and never lands twice, while a refusal is read again within the landing run that met it and cleared by the next landing run, which lands again; the `aftermath` step then appends the sentence `#<item> landed on <date> with PR #<pr> (<sha7>); freed: <labels, none or unknown>.` to the `now` of the item's parent (`aco item edit <parent> --now-append`, capped to one line of 512 characters by cutting the freed list, a repeat write a no-op) and reads the item's state, the claim and the parent's `next`. For a parent aco names `OWNER/REPO#<n>`, one in another repository, the sentence names the item and the pull request with this repository (`OWNER/REPO#<n>`), and the check on the parent's `next` looks for that name; in this repository it looks for the bare `#<item>` or that name. Names compare without regard to case. The name is read from the merged pull request; when that read fails, a foreign parent gets no sentence and `requiredHeadActions` asks the head to append it. An item without a parent gets no sentence. A pull request body line a head action names is the head's to write before it starts the landing run.
- `e2eAfterCi`: false. Pass `true` on a lane whose `e2e` has no local entry point, so
  the tester would only read CI (a CI-only lane); see stage 4 for where its tester starts.
  A value that is not a boolean is refused at input.
- `e2eNone`: unset. A non-empty string, the reason the lane changes nothing a person or agent drives (tests,
  documents no agent reads, CI configuration CI proves); no tester runs and `e2e` is not passed. The lane never
  infers it from prose. It excludes `e2e` and `e2eAfterCi`; an empty value or one beside either is refused at input.
  `e2eAfterCi` is for a tester that reads CI's output, `e2eNone` for a lane where nothing is driven.

## Routing defaults

`defaultRouting` in `lane/choice.js` is the table, by the lane's risk.

- The fixer runs as `rework` from the third fix round of a run on,
  counted over review, test and ci rounds together. A continued run counts its
  rounds anew, so pass `routing.fix` for a lane already past its second round.
- A fix batch whose blocking findings are all docs and that carries no fold-ins
  runs as `mechanical` in every round.
- Effort is capped per model (`EFFORT_CAP`, except the stand-in gate; a model
  without an entry is capped at high). Without `operatorWord`, an override above its cap, or a
  model the lane's routing lacks (such as Fable), is refused, and the refusal
  names `operatorWord`; with it, see Optional args (`HEAD.md`, "Model routing").
- The gate runs on another provider than the builder, except the one Claude gate
  opus/high, which `routing.gate` may name while Codex is at its usage limit and
  which runs as a fresh Claude reviewer. Any other Claude gate is refused at input.
- `routing.gate` may name `gemini-4-neon` at `high`, the Antigravity gate, the only effort the
  model accepts and only for the gate (a review, build or fix on it is refused at input). Its
  courier is the Codex courier with the Antigravity row: the providers skill's read-only `agy`
  command inside the `bwrap` bind, with the composed model id `gemini-4-neon-high`, the rules of
  the `code-reviewer` agent inlined in the brief, and a deny list for MCP tools and URL reads. The
  seat runs no command, so for every size the start line writes the whole lane's numstat and `git diff`
  outside the bind into `lane.diff`, the only file of a directory of its own beneath the scratch,
  gives agy that directory with `--add-dir` and names the file's path and line count in the brief.
  The diff never travels in the prompt: agy 1.6.4 reads such a file whole in ranges, but cuts a long
  prompt on standard input without failing and still returns a verdict. A brief that itself reaches
  the 128 KiB argument limit of agy is a failed start. The
  printer's `judge` step in the start line reads the one JSON envelope fail closed: only an agy exit 0, status
  `SUCCESS`, no denied action and a `structured_output` valid against the verdict schema write the out file, so any other
  run ends with a non-zero marker or no valid out file and is a failed round. A failed Antigravity
  seat carries no usage limit and no refusal (their shapes are unobserved) and never reaches the
  stand-in. agy writes nothing until it ends, so its run log stays unchanged from the start and
  `SILENCE_LIMIT_SECONDS` bounds its whole run. The network stays open.
- A Codex gate run that exits above 0 and whose last non-empty run-log line starts with
  `ERROR: The '<the routed gate model>' model is not supported` is refused for its model;
  the script re-checks that line as it does the usage limit's. On every risk class, the sampled
  look and the owed re-check included, the lane then runs the opus/high stand-in itself, a fresh
  Claude reviewer with the gate's brief, in the same round as the review, whose verdict is kept.
  The stand-in holds for the rest of the run: later gate rounds run on it with no new Codex
  courier, and the record, `routing` and the head actions name opus/high as
  the gate. The head names it in the pull request on every risk class. A new run tries Codex
  first. A Codex review seat (`reviewer` codex) refused for its model is replaced the same way:
  the opus/high stand-in runs with the review's brief in the same round and is held for the rest
  of the run, and the head actions add naming the opus/high stand-in as the independent reviewer
  in the pull request body. A login error, an unknown model, a capacity line, a usage limit and
  any other failed run keep their ends.

## The same run again

A run whose session stopped inside a step (a usage limit, a crash) goes on as
the same run again, not as a new run with `pr` and `tip`: a resume there means a
new run's arguments, here the stopped run itself continues.

1. Commit the worktree's uncommitted edits as a checkpoint.
2. Take over the claim with `aco handover`, as the `atelier:aco` skill's Land
   section gives it.
3. Copy the run's directory, `subagents/workflows/<run id>`, from the old
   session's project directory into the new session's, and recreate the run's
   `scratch` argument path empty.
4. Call Workflow with `resumeFromRunId` set to the stopped run's id, `scriptPath`
   the script the run started from and its original args verbatim (from the old
   transcript's Workflow call). A head
   copies `lane.js` into its scratchpad as `lane-<sha>.js`, so a lost copy is
   restored with `git show <sha>:plugins/atelier/workflows/lane.js`. A wrong
   script shows as finished steps starting again: stop the run. The copy's relay
   calls find their printer by the blob id the copy carries, in the plugin root, a
   sibling version or git's objects of the repository that holds the plugin root, so the commit
   that holds that printer must be in those objects.

A new run is only for when that cannot work.

A run that neither ends nor returns, whose journal ends in a started line for an agent whose transcript ends in the
usage-limit message and in which no limit-probe agent started, is stalled by the runtime: its agent call never settled
(reported upstream), so no lane script can observe it. Stop the run and, after the limit's reset, resume it as the same
run with `resumeFromRunId`, as the steps above give.

A resumed run replays its first `aco lane-record begin` from the cache, so it goes on under the stopped run's id. When
the stopped run had stored an entry under that id and the resumed run's record differs, aco refuses the add with the
`--json` reason `entry_conflict` (its `docs/specs/lane-record.spec.md` takes an identical entry again as `already_added`).
The lane then begins the segment again under a new run id, the minted one and `-r<n>`, at the end tip of the entry the stopped run stored (read with `aco lane-record show`), so the
new entry follows it, and adds the file already written there; the stopped run's entry stays stored. When the newest stored
entry was begun and never added (the stopped run died inside its segment), it has no end tip: the new segment begins
at that entry's start tip, so the entry stays a lost run, which aco shows as an incomplete lane and the new entry
does not follow.

The same run again starts the stopped step as a fresh agent on its routed model
and carries nothing of the stopped agent's context, so the check before it
(`HEAD.md`, Steps) finds nothing to restart. Steps after the stopped one
may replay from the run's cache. A build or fix step is told the commits since
its start ref and the uncommitted edits, so it judges and continues them; a run
started before a change to the lane source gains nothing from it.

## Pull run

An approved lane whose pull request conflicts with main is brought up to date by
`pr`, `tip` (the approved sha) and `deltaFrom` = `tip`, with neither `fixFirst` nor
`foldIn`: the head's word that the lane is approved at `tip` and needs main. Every
other argument is the lane's own, `risk`, `routing`, `generated` and `ledgers`
included. The sync merges as in any run; when `origin/main` is already in `tip`,
there is nothing to pull and the run ends `awaiting-head` at `sync` with the landing
run as `resume`. A merge the sync finishes itself starts no fixer; a conflict left
over goes to a fixer. The review, and the gate on a material lane, judge what came
after `tip`, and the tester and CI run as in any run, `e2eNone` included.

## Awaiting-head results

Every awaiting-head result carries exactly one of two keys. `resume` holds the next run's form and replaces the run's `build`, `pr`, `tip`, `deltaFrom`, `answers`, `fixFirst`, `foldIn` and `land` as a whole: none of the old run's values of them survives, and every other argument stays as before, `risk` and `routing` included (a new run without `risk: "material"` drops the final gate). Its `deltaFrom` starts what the same run would have reviewed next, never later, and travels with what that review would have been told: the run's own arguments where the run did no work yet (a refused begin of its first segment, an item or stored runs it cannot read, the worktree check at the usage limit, the first scope check), the start of a review round that gave no verdict, or the origin of a fix round (the tip before the fixer for the run's own findings, the head's own `deltaFrom` and `answers` for the batch he carried, none when he gave none), or a landing run that aco refuses as `is not mergeable (dirty)`, whose `resume` is the [pull run](#pull-run) with `deltaFrom` equal to its `tip`. Every other stop has none, so the new run reviews the whole lane, and its `answers` are still told to the first review. A build run's `resume` has `build` until its builder committed, then `tip`, and `pr` and `tip` once the branch has an open pull request, whether this run opened it or the lane found it when the run started; a pull request list that cannot be read leaves `pr` out. `noResume` is one sentence: why no single run continues the lane and what the head decides first (a dispute with nothing committed, the third gate REVISE, quality's merge door refusing a red of declared loosenings). The result's actions end with a line that says which, then the abandon line, and so do those of any other result that carries `resume`; a landing run's awaiting-head result, one at `input`, and that of a pull run that finds nothing to pull, end with that line alone and name no abandon line. A `resume` holds only if the head first does what the reason and the actions above ask, such as settling a dispute.

A begin or an add that aco refuses because another session holds the claim (the operator restarted the head) names aco's refusal in the reason, unchanged (a begin is not retried for it): do what it says first (`aco handover`, as the `atelier:aco` skill's Land section gives it), then start the run in `resume`, which for a first segment's begin is the same run again.

A head that finds a run stopped awaiting-head, or lost, reads `aco lane-record show <n> --json`. The lane is approved at a tip when its stored runs hold an approving verdict at that sha for every stage its risk requires: review, and the gate on a material lane. Land by starting the landing run (`land: true` with `pr` and `tip` that sha; it runs `aco land <pr> --head <sha>`) only when the lane is approved at the pull request's head, the newest `test` verdict at that sha approves or the lane declared `e2eNone`, and CI is green there, or red only in `quality / verdict` and `quality / sonar` with the door's dry run at exit 0. Otherwise a run that returned a result goes on with its `resume`; the rest of this paragraph derives the next run for a lost run, which returned none. Start a new run: with `pr`, `tip` and `deltaFrom` the last approved tip when it is an ancestor of the head, not the head itself, and the head has no approving review; with `pr` and `tip` and no `deltaFrom` when the head has an approving review but its gate, `test` verdict or CI is missing or red (a head with a review approval only is not yet approved on a material lane, and the repeated review is the cost of that rarer case); when only CI is red there, the run takes `deltaFrom` equal to `tip` and `fixFirst` holding the CI finding, so its review reads only the fixer's commits. A run killed in the middle of a segment leaves a begun run without a record; the path above still holds. A CI finding read after the tester's pass begins no segment until a stage of it starts, so a run that ends ci-red without a fixer leaves none.

- The scope step reads the worktree's checked-out branch before it pushes. A HEAD detached at a
  descendant of the local lane branch is re-attached (`git checkout -B <branch> HEAD`, a
  fast-forward) and the run goes on; any other state (detached elsewhere, another branch, the
  lane branch behind `origin/<branch>`) ends the run `failed` at `scope` and names it. The
  same check follows a fixer's retried push. The builder, fixer, tester
  and Claude reviewer briefs forbid checking out a commit.

- A fixer whose commits the remote branch lacks makes the lane push once more through the
  scope step. When the remote branch still lacks them, the run ends awaiting-head at `fix`
  with the reason `push failed` and the push's error output, carrying the fixer's tip; it
  never reports that the fixer changed nothing while the worktree's tip is past the remote's.

- A normal lane whose item number is divisible by ten reads its begin step's
  `aco lane-record show` for the sample: it takes the sample only when no stored run ran
  `gate`, and a stored run whose last gate verdict is REVISE, or a lost stored run, owes the
  gate: a lost run's gate reads the whole lane, a REVISE's re-check the run's range, and it runs beside the review and ends awaiting-head
  like a material lane's gate when it gives no verdict, never skipped. When the read fails, the
  lane ends awaiting-head at `record` before any review and takes no sample: start a new run once
  the stored runs can be read. A sampled gate's re-check that gives no verdict ends awaiting-head at
  `review` with the resume arguments of the usage limit.
- A refused Codex gate or review seat, the sample's included, never ends awaiting-head (an Antigravity seat is never refused, only failed): its
  opus/high stand-in runs in the same round and its verdict counts as the seat's. A stand-in that ends without a
  verdict keeps today's ending: a first sample is skipped (`gate none`), any other gate fails the
  lane (`failed` at `review`).
- A courier that wrote a different brief than the script composed is
  started once more. A second mismatch returns awaiting-head at stage `review`
  with a `resume` of the usage limit's form (`pr` once open, `tip`, and on a delta round
  `deltaFrom` with the round's range as `answers`, otherwise the head's answers where he gave them) instead of failed.
- A courier kills the detached run (Codex or Antigravity) when its run log stays unchanged for
  `SILENCE_LIMIT_SECONDS`, and the review
  starts the courier once more with the same model. A second silent run returns
  awaiting-head at stage `review` with a `resume` of the usage limit's form
  (`pr` once open, `tip`, and on a delta round `deltaFrom` with the round's range as `answers`,
  otherwise the head's answers where he gave them); the gate never falls back to another model.
- A courier that cuts its brief out of its own workflow transcript and finds
  none, twice, returns awaiting-head at stage `review` with `requiredHeadActions`
  (report the defect to marketplace, run the gate through `routing.gate`), which stay
  first, and a `resume` of the round: the same defect meets a run that keeps the Codex
  gate, so the head routes the gate first.
- A networked call of the scope or ci printer that fails with a network error
  (cannot resolve or connect to GitHub) or that GitHub's rate limit refuses
  (primary or secondary) is retried twice after `NETWORK_WAIT_SECONDS` (`lane/printer.py`); a
  call the rate limit still refuses makes the relay wait for the time GitHub's
  answer headers name (`retry-after`, else `x-ratelimit-reset` of a quota with
  nothing remaining; read off one call per quota; a time already past counts as
  none), or, when they name none, for
  `RATE_LIMIT_PAUSE_SECONDS`, doubling, at most `MAX_RATE_LIMIT_PAUSES` times
  (an agent step, at most `RATE_LIMIT_WAIT_BOUND_SECONDS` in total), and run
  the step again (a rerun the rate limit refuses again may wait again, within the
  same bounds and at most `MAX_RATE_LIMIT_WAIT_CALLS` waits in total); a call
  that stays unreachable, or a wait that ends on those bounds, on a quota's
  unreadable headers while no other quota names a time, or on a time more than the total bound away (the reason says how long
  the lane waited), ends the lane awaiting-head at `scope` (resume
  with a new run with `pr` (once open) and `tip`, and `deltaFrom` where the stop names it) or
  at `ci` (resume with `pr` and `tip`; a resume from `ci` runs scope and the
  review again) with "GitHub is unreachable" instead of failed; a refusal by the
  rate limit says so in the reason. At `ci`, when review approved and the tester
  passed on the tip, `requiredHeadActions` name the head's way without a new run:
  read the tip's check runs over REST and start the landing run once at least one exists and every one is green. The pending
  `ci` stop below and the `fix` stop of a CI-only batch the fixer disputed with no commit
  name it under the same condition. The printer reads the pull request over REST (`gh api`), which spends no
  GraphQL points; `gh pr checks` stays on GraphQL.
- A relay command is `atelier_relay.py <blob id> <worktree> <step> … <nonce> <crc>`: the launcher
  in `plugins/atelier/bin/` finds `lane/printer.py` by the git blob id the script carries (`PRINTER_BLOB`)
  in its plugin root, a sibling version directory or git's objects, and refuses before any command when no
  file has that id, so the command is a few hundred characters and no agent types a copy of the printer.
  Its last argument is the CRC32 of the arguments the
  script built, the worktree (the first after the blob id) and the step's own arguments
  included. The printer checks it before its first command, runs its commands in the
  worktree and ends before any command on an argument that starts with a dash, so an agent that retypes a path, a run id, a sha or the
  worktree gets none of the printer's commands run with the mistyped value: the printer prints no
  relay line, the reader fails the line, and the one reread follows. A courier types no Python
  source. It cuts its brief out of its own workflow transcript and compares its checksum through the printer's
  `cut` step, in the same command line as the command that reads the brief, and the Antigravity seat's envelope is
  read by the printer's `judge` step. Both are launcher calls under a CRC of their own and print no line: a refusal
  ends the command chain non-zero, and `cut` names `NO_BRIEF_RECORD` or `BRIEF_MISMATCH`
  (a retyped path or token fails the CRC before the step does anything). No courier command is `python3 -c`.
- A relay line carries no value equal to its default (an exit code 0 with no error text, an empty list, a null that
  reports nothing, a stored-runs view with nothing stored): one declaration per relay step in the shared block of `lane/printer.py` (the script carries it as `RELAY_SHARED`) names the
  defaults, the printer leaves them off, and the script puts them back only after the line's CRC32 passed. The reader
  leaves the declared defaults off before it compares the CRC32, so a copy that writes a default back still passes. A
  null that reports a failed read (the claim flag after a failed `aco brief`, the number of an open step that found no pull request) is no default: the printer prints it, and a copy that tidies it away stops with the CRC reason and the
  printed line, which a stop's reason and actions name.
  The error values of a line's failed commands share one per-line budget; a value over its share keeps its front and
  ends with `...`. A line that fails its CRC twice adds the first failed command's exit and the front of its error to
  the stop's reason.
- A CI answer that is not green, while the printed listing shows no failed check
  but a pending one, a run of the head not completed (the watcher's cap ended
  in a queue) or a required context missing from the listing, whatever failing
  entry the watcher answers, unless it is `mergeable`, is pending: no fixer starts,
  no fix round is spent and the history records the step as `PENDING`. When the answer is
  not green, names no failing entry and the listing shows no failed check, the CI read
  alone settles the round, so no fixer starts without a finding: it is green when every
  listed check passed or was skipped, every required check is listed and passed, no run
  of the head is open and every reading succeeded; `PENDING` when something is pending or
  missing; else the run ends awaiting-head at `ci`, its reason naming the failed reading
  or the check that is neither passed nor pending. A green answer whose listing
  lacks every required context is `PENDING` too: a check such as the verdict
  appears only after the others finish. The watch is bounded, and a bound that is
  spent with a context missing or a check pending is reported as not driven, never
  as red. A head with no check registered within the delivery bound (GitHub may
  deliver a push late) is the same stop, `PENDING`, and its reason says so. A registration
  wait that finds the pull request `CONFLICTING` ends at once with the `mergeable` entry.
  The first pending read of a run is watched once more, by the same step under its own
  number (`ci-<n>`), at the same tip and with no new review or fix round; a tester still
  running stays running and none is started beside that watch. A
  ready-to-land result whose CI ended only in that second watch says so in
  `ciSecondWatch`. A second pending read ends the lane awaiting-head at `ci`, its reason
  naming the pending checks and both watches. A second watch that is lost (the watcher
  returns no result or a problem, or its CI read cannot read the pull request) ends the
  lane the same way, its reason naming the first watch and why the second gave no answer;
  any other lost watch ends it failed at `ci`. At a lost watch the stop of a tester still
  running comes first: without a usable result it ends the lane at `test`. A pending read
  of a watch that re-ran a job (a setup-step failure, or a fixer-disputed flake) gets no
  second watch and ends the lane the same way, naming the pending checks. Resume with `pr`
  and `tip` once CI has finished.
- When the open checks of a CI read are `quality / verdict` (with a job link) and at most
  `quality / sonar`, all red, the ci step runs quality's merge door as
  `quality merge <owner>/<repo>#<pr> --head <head> --dry-run` (never without `--dry-run`) and relays only its exit
  code and `error:` line, as `door`; a call the printer's bound cuts, or one that fails with a network or
  rate-limit marker, is the `unreachable` ending. Exit 0 ends the read as green for the lane: the red entries are no finding,
  the history records `DOOR` with none, no fixer starts, also when main shares the red,
  and the ready-to-land landing-run action says the pull request lands through the door,
  which `aco land` runs itself and which needs the head to hold the base's tip. Any other
  exit with `quality / sonar` red keeps the routing of the red checks (a fixer, or "red on
  main too"). Any other exit with Sonar green and a verdict log of only declared
  loosenings ends awaiting-head at `ci` with `noResume`, the door's `error:` line and the
  move of a gate pin below quality v0.29.0 (it has no `--head`); a verdict log of an
  undeclared loosening or another cause goes to a fixer. The dry run is read before the
  shared-with-main ending, and a verdict log that cannot be read is ignored only when the dry run
  exits 0.
- A Claude agent of any stage (builder, reviewer, fixer, tester, CI reader or
  mechanical step) that fails with its account usage limit returns awaiting-head
  at its stage with `claudeLimit` (`resetsAt` when the error names a reset), the
  `history` so far and the resume arguments of that stage (`pr` once the pull
  request is open, `tip`, and `fixFirst` or, on a review round, `deltaFrom` and
  `answers`; `build` before the builder returned a tip; at the worktree check, the run's own arguments), never failed. A Claude reviewer is not retried on a
  limit, and no role moves to another model or provider. The same holds for an
  agent the runtime ends with null while a probe agent of the same model ends
  with null too.
- A sync whose merge is clean but leaves the tip without `origin/main` (trunk moved while it merged: no note, and git's merge of the tip and `origin/main` shows no conflict) runs again, fetching and merging anew, up to `SYNC_TRIES` (3) merges in all. Trunk still ahead after the last one escalates at `sync` with a reason saying `origin/main` kept moving. A conflict, a note, or a failed command ends the loop at once as below.
- A run started with `pr` and `tip` whose sync hits a merge conflict outside `ledgers`
  and `generated` does not escalate: the sync's printer reads git's own merge of the
  tip and `origin/main` (not the sync agent's note), and a conflict it names, or a
  path list it cut at `PRINTED_PATH_LIMIT`, starts a fresh fixer with a `mergeable` finding ("the lane
  conflicts with origin/main in <paths>"), first in the carried batch and
  deduplicated against a `mergeable` finding `fixFirst` carries. Its fixer gets the
  plain merging brief, never the CI one, and a disputed answer that changed nothing
  goes to the head, never to a CI re-run. A conflict only in `ledgers` and
  `generated`, a merge-tree error, a failed generated command, fetch or push, and a
  sync that reports a conflict git's merge-tree does not show keep `escalated` at
  `sync` with the agent's note; a `build` run has no sync. The review reads the merge
  through `git log -p --first-parent --remerge-diff` (over `deltaFrom` when the run
  carries one, else over the fixer's commits), naming the conflicted paths, each to be
  checked against both sides (`git diff M^1 M -- <path>`, `git diff M^2 M -- <path>`),
  and every other path the merge commits change; a lost intent or behaviour neither
  side had is blocking, and a merge commit that edits more is not rejected. A fixer
  that finds the sides contradicting each other ends the run `escalated` at `fix`;
  its `resume` holds `fixFirst` with the `mergeable` finding and the run's own
  `deltaFrom` and `answers` (none when the run had none), never the synced tip. Settle it by
  writing which intent wins into `answers`, which the next fixer reads, or by merging
  by hand. A conflict alone counts as one fix round under the `ci` budget and
  `fixRoundsByStage.ci`; joined to a carried batch it is that batch's round (`test`).
  The history gets `{ after: 0, by: "sync", conflict: [paths], tip }`, which adds no
  Blocking entry and no miss: a sync-raised `mergeable` is no stage's finding, unlike
  CI's.
- A CI red that main shares ends the lane awaiting-head at `ci` when nothing of the
  lane's own is left, and starts no fixer: a check red on the base branch's head too
  counts as shared, and so does a finding the CI reader marks `advisory` (a dependency
  or advisory scan finding naming a package and its manifest or lockfile path) whose path the
  pull request does not change. The reason names the shared checks and the withheld advisory
  findings. The head fixes it on main, then resumes with `pr` (once open) and `tip`; add `fixFirst` when
  the lane's item is that repair. A finding that names a changed path, or no path, still
  goes to the fixer, and a run with own findings sends it only those.
  A check red on both counts as shared only for the same cause: the printer reads the
  log of the base tip's red job once per such check and lists the tests it failed
  (pytest `FAILED`, node `not ok` and `✖` lines), the CI reader lists the tests the
  branch's job failed (`failedTests`), and a branch job that fails a test the base's job
  did not is the lane's own red and goes to the fixer; a job that names no failing test,
  stays shared by its name; an unreadable base log lists no test, so a failed test the branch names is its own.
- In a CI round the fixer merges main only for a `mergeable` finding; any other
  CI finding it fixes in commits, or disputes with evidence when the red lies
  outside the diff or passed on its own re-run, and commits nothing for a
  dispute. A merge-only answer to any other batch, in any round, is rejected
  ("the fixer only merged main and fixed nothing"), and so is a merge-only answer
  rejected on its proof. The merge is already pushed, so the lane adopts the
  merged tip and ends awaiting-head at `fix`; the reason names that tip, and the
  resume is a new run with `pr` and it as `tip`. Other rejections end failed at
  `fix`.
- A fixer that answers its whole batch in the pull request body or an item
  comment and commits nothing is no failure.
  The fix brief tells it to report such an answer in `outside`, never as
  `removed`, and hands it the run's `answers`. A finding it lists in `outside`
  and also reports as `removed` counts as the outside answer on an unchanged
  tip; a `removed` proof with no diff and no outside answer fails at `fix`, and
  its reason names `outside`.
- A fixer that changes nothing because the tip already meets every carried
  blocking finding (an earlier fixer's commits) lists each in `resolved` under its
  finding number with its evidence and disputes none: the round goes on to the re-check of the
  commits since `deltaFrom`, or the whole lane without one or when `deltaFrom`
  equals the tip and the fixer commits nothing. A finding in
  `resolved` without evidence still fails at `fix` with "the fixer changed
  nothing".
- The same holds in a run's own fix round when every blocking finding is the
  tester's and the tip has moved since the tester started on it (a CI fix, say):
  each finding listed in `resolved` with its evidence, the unchanged tip is
  accepted without a review and the tester runs again on it with those findings;
  its verdict decides. Such a finding needs no regression test, and a test run
  for it that passed needs no failing run before. A CI or review finding of the current tip in the batch, or
  a tester that started on the current tip, fails as above.
- A fixer answers a finding as removed (dead code or a test that pins nothing)
  without copying a diff: the lane measures the diff of the finding's path in
  the fixer's commits (start tip to its tip, first-parent only, so a merge of
  main shows just its conflict resolution) and hands the raiser the size and
  the git command that prints it, which the raiser runs itself. A `where` that
  names no path (a CI check name), or whose path those commits leave untouched
  (a check reports where a rule is declared, the removal sits where it broke),
  is judged by the whole range of the fixer's commits, and the raiser is told
  that the finding's own path carries no diff. A removal whose range is empty
  fails the run at fix.
- A builder or fixer that returns no result while its worktree holds commits
  past the start tip or uncommitted work has that work committed as an
  unfinished checkpoint and pushed by a lane step, which opens no pull request;
  the lane returns awaiting-head at stage `build` or
  `fix` with `resume` (`tip`, plus `pr` when one is open, and `fixFirst`: the remaining blocking
  findings, or after a build a finding that tells a fresh finisher to complete
  the build brief). When the checkpoint push fails or the network is unreachable, the
  result is the ordinary `scope` (or `failed`) result, now carrying `resume`. A
  worktree with nothing new stays failed. A cut build is not handed back
  while no Claude usage limit is set: the same run goes on at a fix round whose
  only `fixFirst` entry is that build finding, so a fresh fixer finishes the
  brief and the run continues to the review; a second cut in that round, a
  usage limit or a failed checkpoint push end as described above. A run resumed with that build
  finding as its only `fixFirst` entry goes on to the review when the fixer
  changes nothing and reports `briefMet`: the checkpoint is complete, and the
  review judges the whole lane as for a first build, even when `deltaFrom` is
  given. Any other finding a fixer leaves without a change still fails the
  run at `fix`.
- The open step: a run with no `pr` opens the pull request after the first
  review (and the sampled look) approve and before the first CI read, so no CI
  run starts on a tip no reviewer has seen. One relay step adopts an open pull
  request of the branch when one exists, else runs `gh pr create --head <branch>
  --title <the item's title> --body-file <scratch>/<tag>-pr-body.md`, with the body
  the lane writes (`Work-Item: #<n>` and `Closes #<n>` on their own lines, then
  the builder's `body`), and runs `aco check <pr>` once. One refusal lets the
  lane go on: the pull request closes the last open child of its parent (below,
  at the paths outside the claim). A failed or unreachable
  call, or any other `aco check` refusal, ends awaiting-head at stage `open` with what
  the head does. When the pull request exists, the reason and the resume name `pr` and
  `tip`, so the next run reads its live body. When none is known, the reason says to open
  it by hand and start with `pr` and `tip`, or to start with the tip alone, the resume,
  so that the lane opens it. A run with `pr` and `tip` opens nothing.
- The local-path check: before `gh pr create` and before a patch the printer rewrites an absolute
  path under the worktree in the body file to its repository-relative form and
  refuses a body that still names HOME or the scratch directory, each bare or
  not, or a path beneath the temporary directory, whose bare name passes (read
  from the printer's own environment and the body file's directory), posting
  nothing and ending awaiting-head at `open` with the line. The lane is the one
  poster of the body: a fixer returns the whole amended
  `body` and never patches it, and once the pull request exists the lane's patch
  step (`gh api --method PATCH`) runs the same check on it and ends awaiting-head
  at `fix` naming the line, posting nothing. A fixer on an existing pull request
  reads the live body and returns the whole amended live text, so a body edited
  by hand is its base. The lane adopts the amended `body` after the scope push,
  so a stop of the scope step drops it.

## Result

A landing run ends `landed`, `awaiting-head` at `land` (aco refused, the pull request head is another commit, the poll bound ended before aco answered, or the step's line could not be read; `resume` is the same landing run or, after `is not mergeable (dirty)`, the [pull run](#pull-run), and a refusal's `reason` names the kept output file, which the next landing run clears) or `failed` at `input`. `landed` carries `approvedTip` (the passed tip), `landedHead` (the head GitHub holds for the merged pull request, read after the merge), `merged` (the merge commit; aco's `LANDED pull request #<n> already` is a merge too and names none, so it is read from GitHub beside the head, `null` when that read fails), `freed` (`unknown` when aco printed no `freed:` line, never `none`), `next` and `notes` (aco's `uncovered:` lines), and its claim is released by aco; the count of the signal compares `approvedTip` with `landedHead`, and one difference rolls back at once. Once aco has merged, the run ends `landed` whatever follows, runs no step in the worktree and offers neither a resume nor an abandon: aco's exit code and error line when it exits non-zero after the merge (the quality door failed, or a signal reached it) with the kept output file that holds the door's lines, aco's `quality merge was killed` line, aco's own sentence of an incomplete follow-up with that file, its `worktree:` lines but exactly `worktree: removed` (a kept worktree, a branch or a section left behind), `trunk:`, `hint:` and `reinstall:` lines, a head that cannot be read or differs, a parent write that failed (with the sentence to append), an item still open, a claim still held, a parent whose `next` still names the item and each of these reads that failed, with aco's error, stand in `requiredHeadActions`.

The result lists the action fields first (`status`, `stage`, `reason`, `requiredHeadActions`, `resume` or `noResume`) and `routing` and `history` last, because the host cuts a long result.

`sampled` is `true` when the lane's gate ran as the sample or as the re-check an earlier run owed,
`false` when none was due and `"skipped"` when the sampled look gave no verdict, with the reason in
`sampledReason`.

Every follow-up a reviewer, the gate or the tester reports carries a required
boolean `inPlace`: true when it meets `IN_PLACE_RULE`.
`followups` holds each follow-up the lane left open, one the fixer declined with
its `declined` reason; `folded` holds those a fixer resolved: each entry is done, never open, and says so with
`resolved: true` beside `tip`, the tip of the accepted fix that resolved it.
A path outside the claim does not stop the lane and asks no rescope. aco's scope check alone decides the claim, and a lane-shared path counts as inside it. The ci step runs `aco check` on each tip it reads, and a ready-to-land result whose final read printed `uncovered: <paths>` names those paths in one `requiredHeadActions` entry: revert each path that does not belong to the item and land the rest, which aco notes; a result without such a line has no entry. When that `aco check` exits non-zero or did not run, the result carries one entry that says the read failed and asks the head to run `aco check <pr>` before landing, unless the result names an unclosed parent (below), whose entry already asks for that check; the lane does not stop. When `aco check` refuses only because the pull request closes the last open child of its parent (LAND-21 of aco's landing grammar, told by its sentence), the lane writes no closing line for the parent: a ready-to-land result has one entry in `requiredHeadActions`, before the landing, that names the parent, asks the head to add `Closes <parent>` when its `Done when` is met and otherwise to cut or name the work left, and to run `aco check <pr>` after the edit, which also names the paths outside the claim that the refusal hid. A later `aco check` that accepts the pull request or refuses it for another reason drops the parent; one that gave no answer keeps it. The stops that hand the head the landing have the same entry before it: at stage `ci` pending checks or unreachable GitHub on a proven tip and a refusal of quality's merge door, at stage `fix` a disputed CI-only batch on a proven tip.
The review brief says so: a blocking finding of kind `claim` is dropped from the round, whatever its `where`,
and listed in the review's or the gate's history entry under `claimDecided`; a round it alone made REVISE becomes APPROVE and counts no REVISE toward the gate stop.
Every finding of another kind stays blocking, on any path.
The tester's history entry of a surface lane carries `design: { capture, note? }`, `capture` being `not reported` when the tester gave none.
On a PASS the entry also carries `recording: { digest, tip }` or `recording: { gap }`: the tester of a surface lane records its drive into `<scratch>/<tag>-e2e-<n>.webm` and reports `recording: { recorded, note? }`,
the lane's `recording` relay step runs `aco recording add` on the file, and the digest is the `sha256:` line aco printed, with the tip the tester drove. A tester that reports none, a refused file, a relay step that ends without a result or an unreadable line,
and a printed digest that is no `sha256:` and 64 lowercase hex digits each end in a `gap` naming the cause; none stops the lane, and no digest is ever invented. A round that does not pass, and a lane without a surface, write no `recording` key.

A result `ci-red` or `unresolved` from a spent budget carries `resume`: `pr` (once open),
`tip`, `fixFirst` holding the remaining blocking findings and `deltaFrom` where the
round would have reviewed from: that tip, or for a carried batch (a budget of zero
reaches it) the head's own `deltaFrom` with his `answers`, none when he gave none.
A new run with exactly these arguments starts at the fixer and reviews only its
commits.

The result carries `record` and `requiredHeadActions`.

`record` is the path of the lane record file aco last stored, `<scratch>/lane-record.json`, which aco reads
(its `docs/specs/lane-record.spec.md` owns the schema). After a later add that aco refuses, or a later cut that differs from the script's record, the file holds that unstored content. The script builds the record from its own
state: per stage the model and effort (`none` for a stage the segment did not start, except `land`, which always names the landing choice), the fix rounds and blocking findings by stage
(`review`, `gate`, `ci`, `test`; a stand-in counts as gate), the risk class (`material` or `normal`; a lane outside the workflow writes its own record as the aco skill says), the experiment tag, the sample (`taken` when the final gate ran as the sample or as an owed re-check, `skipped` when the sampled look gave no verdict, `none` when no look was due, as on every material lane) and `recut`,
the misses by stage (at or below the blocking findings over the claim's stored runs where aco knows the counts: it judges each add under its `docs/specs/lane-record.spec.md`, not one segment's record, and leaves a lost run's count and a record that states no misses unjudged; a gate, CI or test finding raised after a
review approved the range counts, except a gate finding of the approving review's own round and a CI finding
whose check the CI reader marks `deterministic` and whose fix the fixer reports in `noBehaviourChange`; the
review stage counts none). The misses also see the earlier runs' approvals: right after its begin a run reads
`aco lane-record show <n> --json` through its relay, which reports only the exit code and error, the run's own
`follows` and the shas of the stored review verdicts `approve` of the other runs. When the run follows, an
approval of an earlier run counts as one of this run, with both exemptions kept: a gate finding on a sha an
earlier review approved is no miss either. A run that does not follow counts only its own approvals (aco shows
the lane's misses as unknown then). When the read fails, the record leaves `misses` out, aco shows the lane's
misses as unknown, and the result names the gap in `missesGap`; the status stays. After a successful read the result shows `storedRuns`: the run's `follows` and the shas it read. The record also holds each review, gate and `test` verdict with the full sha it judged (the tester's is the tip it measured, `approve` for a PASS and `revise` for a FAIL; an unusable answer states none), of the review and gate verdicts the approving one last. No model retypes it: the add
relay's `cut` printer call cuts it out of the relay agent's own transcript into the file and compares its CRC32 with the script's,
and only then runs `aco lane-record add`, which judges the file. A record aco refuses, or a cut that differs from the script's
text, ends the run `awaiting-head` at `record`; so does a tip no review or gate verdict judged (a clean merge of main after the last review),
since aco lands only the head the last of them judged, and `reason` names both shas. A result names no `record` while aco has
stored none. A lane that hit the Claude usage limit adds nothing more, since the add relay is a Claude agent.

Each run stores its record on the claim as segments, each one an aco run: a span of the run's stages that ends at a
proven point, a review or a gate that approves the tip (stored before the fixer starts, when another reviewer of the round
revises it) or the tester's pass. Its first relay step, the branch check, mints a run id, which the first segment carries; a later segment's id is that
id, a hyphen and its number. A `build` run runs
`aco lane-record begin <n> --run <id>` right after that check; a run started with `pr` and `tip` runs it right after its
sync and its scope check have passed, with the synced head as `--start-tip` (a run that starts at a fixer, with `fixFirst`
or `foldIn`, right after the sync, since its scope check follows the fix), and a run that ends at `sync` or at its scope
check before any fixer is never begun. At each proven point one relay writes the record of the open segment and adds it with
`aco lane-record add <n> <path> --run <id> --end-tip <sha> --ran <stages>`; right before the first stage after the point
(a review round, a fix round, the tester), the lane begins the next segment with that tip as `--start-tip`; a run that stops at a proven
point begins none unless a tester is still running, since it needs a begun segment to land
in, so a lane whose gates passed keeps its verdicts on the claim when the run dies later, and a run killed in
the middle of a segment leaves a begun run without a record, whose counts aco shows as unknown. A segment's record holds only
its own slice of the run's history, its verdicts and its own fix rounds, and its `--ran` stages are those the segment started
(`build`, `review`, `fix`, `test`, `gate`; a tester counts in the segment its answer lands in); its finding counts are the
run's counts up to now minus those up to the segment's start, judged by the first begin's read of the stored runs, so the
stored runs sum to the figures of one unsplit run, a finding that comes back counting once; a miss that a later fix proof takes
back stays counted in the record it was stored in. A finding that an earlier segment raised with a fix proof and a later one raises again without one leaves
its blocking count in the earlier record and its miss in the later. aco sums the counts and joins the verdicts over the stored runs; the
approvals of the earlier segments reach a later one through the history. At every stop and every `ready-to-land` with a begun segment, the open
segment is added once the same way (one that started no stage stores nothing and runs no relay, since aco takes no empty `--ran` and the lane
claims no stage that did not run). A review or gate approval that follows another reviewer's revision of the same tip is not stored before the fixer
starts, since aco lands the last stored review or gate verdict. Every tip
aco receives is the 40-digit sha `git rev-parse` resolves in the worktree,
and a `build` run that ended without a tip passes the worktree's `HEAD`. The lane runs `aco lane-record begin` and `add` with `--json` and decides on the `reason` token, and it stores the tester's `test` verdict, so it needs aco 13.0.0 or later. A begin that timed out (exit 124) or that aco refused with the reason `runs_changed` (a concurrent write) is run once more with the same run id and start tip, and an `already_begun` answer to the retry goes on as begun; an add refused with `runs_changed` ends the run `awaiting-head` at `record` with a reason that says the run needs a resume; two failed begins end the run `awaiting-head` at `record` with a `reason` naming both attempts.
Any other refused begin or add, or one whose tip git cannot resolve, ends the run `awaiting-head` at `record` the same way; the `reason` holds the refusal and, for an add, the status
and reason the run would have ended with. Once a run is begun, aco
computes the record from the stored runs: the landing run runs `aco land <pr> --head <tip>` and an abandoned
lane is released with `aco release <n> --abandoned REASON`. Past the input checks, every result that stops short of `ready-to-land` names that release command, except a landing run's and that of a pull run that finds nothing to pull. A run that never began (it ended at `sync` or at its scope check before any fixer, or aco refused its begin) is released
with it, which, unless earlier runs of the claim are stored, records only outcome and wall time; reviewed work not yet stored is stored first, as the aco skill says.
