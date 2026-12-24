---
name: sonar-distributor
description: Turn a repository's SonarCloud and CodeQL findings into exactly ONE distributor issue with the findings classified and sliced — never a fix-by-fix march and never an item flood. Use when asked what Sonar or CodeQL reports for a repository, when a repository is newly onboarded to SonarCloud or CodeQL default setup, when a quality gate or a security alert needs triage, and on the scheduled agent audit cadence (weekly). Read-only against the code; the run produces one issue, its class table, and its slices.
---

Classify findings by class, never by count. A scanner reports symptoms across a
whole tree at once; the cheap win is one exclusion or one versioned exception
that retires a whole class, and the expensive loss is a lane per finding. **This
skill reads scanners and writes one issue; it changes no source file.** Every
repository of the operator is on SonarCloud (organisation `overnightworks`,
project keys `overnightworks_<repo>`) and on CodeQL default setup.

## Analysis mode

SonarCloud runs exactly one analysis mode per project. A repository whose CI
carries the scanner (`SonarSource/sonarqube-scan-action` with `SONAR_TOKEN`,
coverage reports fed) has Automatic Analysis OFF; a repository without a CI
scanner keeps Automatic Analysis ON. Both on at once makes every CI scan fail
with a conflict, and both off means no analysis. Check and set it through the
API, never by hand in the UI: `GET
https://sonarcloud.io/api/navigation/component?component=<org>_<repo>` reads
the `autoscanEnabled` field; `POST
https://sonarcloud.io/api/autoscan/activation` (form fields `projectKey`,
`enable=true|false`) sets it and needs `$SONAR_TOKEN`, sent as in step 1.
Automatic Analysis ignores `sonar-project.properties`; a repository that needs
an exclusion or a rule exception moves to the CI scanner first. Read the mode of
the project at hand from the API above; it is not the same across the
organisation.

The two modes differ for a findings check in one way: Automatic Analysis runs
asynchronously after the push, so a check that reads right away can see the
previous commit's analysis. A repository on the CI scanner has no such gap
because the reusable quality gate (below) scans in its own `sonar` job, and
`quality sonar findings` waits for that analysis before it counts. quality's
README owns how.

## Procedure

1. **Pull the numbers.** One script serves both routes. With `$SONAR_TOKEN`
   in the session it reads with it, and the token travels only in the header
   file, never in an argument: `-u` and `-H` with the value both put it where
   any local process reads it out of `ps`. Without it, it reads anonymously.
   Never search for a credential.

   ```bash
   set -euo pipefail
   repo=<owner>/<repo>
   key=<owner>_<repo>
   out="$(mktemp -d)"
   trap 'rm -f "$out/header"' EXIT
   auth=()
   if [ -n "${SONAR_TOKEN:-}" ]; then
     printf 'Authorization: Basic %s\n' "$(printf '%s:' "$SONAR_TOKEN" | base64 -w0)" > "$out/header"
     auth=(-H @"$out/header")
   fi
   sonar() { # <endpoint> <name=value>...
     local endpoint="$1" pair code query=()
     shift
     for pair in "$@"; do query+=(--data-urlencode "$pair"); done
     code="$(curl -sS -G --max-time 60 "${auth[@]}" "${query[@]}" -o "$out/body" \
       -w '%{http_code}' "https://sonarcloud.io/api/$endpoint")" ||
       { echo "unfinished: $endpoint: no answer, curl names why" >&2; return 1; }
     [ "$code" != 200 ] || { cat "$out/body"; return; }
     echo "unfinished: $endpoint answered HTTP $code: $(cat "$out/body")" >&2
     [ "$code" != 404 ] || [ -n "${SONAR_TOKEN:-}" ] ||
       echo "$key is private, unknown or never analysed: ask for SONAR_TOKEN" >&2
     return 1
   }

   branch="$(gh api "repos/$repo" --jq .default_branch)"
   sonar project_branches/list "project=$key" > "$out/branches"
   analysed="$(jq -er --arg name "$branch" '.branches[] | select(.isMain and .name == $name) | .commit.sha' "$out/branches")" ||
     { echo "unfinished: SonarCloud's main branch is not $branch, or names no analysed commit" >&2; exit 1; }
   case "$(gh api "repos/$repo/compare/$analysed...HEAD" --jq .status)" in
     ahead | identical) ;;
     *) echo "unfinished: analysed commit $analysed is not on $branch" >&2; exit 1 ;;
   esac
   sonar measures/component "component=$key" "branch=$branch" \
     metricKeys=violations,ncloc,bugs,vulnerabilities,security_hotspots,code_smells,duplicated_lines_density,duplicated_blocks,cognitive_complexity,reliability_rating,security_rating,sqale_rating \
     > "$out/measures"
   violations="$(jq -er '.component.measures[] | select(.metric == "violations") | .value | tonumber' "$out/measures")" ||
     { echo "unfinished: no readable violations measure for $key on $branch" >&2; exit 1; }

   page=1
   : > "$out/listed"
   while :; do
     sonar issues/search "componentKeys=$key" "branch=$branch" \
       issueStatuses=OPEN,CONFIRMED,ACCEPTED,FALSE_POSITIVE ps=500 "p=$page" > "$out/page"
     jq -c '.issues[]' "$out/page" >> "$out/listed"
     total="$(jq -er .total "$out/page")"
     [ $((page * 500)) -lt "$total" ] || break
     page=$((page + 1))
   done
   jq -cs 'unique_by(.key)[]' "$out/listed" > "$out/issues"
   held="$(jq -s length "$out/issues")"
   [ "$held" -ge "$total" ] || { echo "unfinished: holds $held of $total issues" >&2; exit 1; }
   unresolved="$(jq -s 'map(select(.issueStatus == "OPEN" or .issueStatus == "CONFIRMED")) | length' "$out/issues")"
   [ "$unresolved" -ge "$violations" ] ||
     { echo "unfinished: $unresolved OPEN or CONFIRMED issues, violations says $violations; read again in a minute" >&2; exit 1; }

   echo "analysed $analysed, files in $out"
   jq -r '.component.measures[] | "\(.metric) \(.value)"' "$out/measures"
   jq -r .rule "$out/issues" | sort | uniq -c | sort -rn
   jq -r '.component | sub("^[^:]*:"; "") | split("/")[0]' "$out/issues" | sort | uniq -c | sort -rn
   ```

   A stop, a refusal, HTTP error or timeout included, makes the run unfinished,
   never clean: write no partial issue and report the cause it names. Where it
   asks for the token, ask the head (the session that dispatched you, or the
   operator when you run as the head). The analysed commit may be behind the
   head of the default branch. The two groupings, by rule and by top-level
   directory, are the whole triage: a rule with dozens of hits is one decision,
   not dozens.

   Then CodeQL:

   ```bash
   gh api repos/<owner>/<repo>/code-scanning/default-setup --jq .state
   gh api repos/<owner>/<repo>/code-scanning/alerts --paginate
   ```

   Read the alerts only after code scanning is proven configured: default setup
   `state` is `configured`, or `gh api repos/<owner>/<repo>/code-scanning/analyses`
   lists at least one analysis. An empty alert list from an unconfigured
   scanner is a silent zero.
2. **Classify every group** into the four classes below. A group belongs to
   exactly one class, and each class has one named action and one owner.
3. **Write ONE distributor issue** per repository. Search the board first
   with two queries, because `closed:` excludes open issues:

   ```bash
   gh issue list --state open --search "distributor" --limit 100
   gh issue list --state closed --search "distributor closed:>=<date 30 days ago>" --limit 100
   ```

   Outside a standing entry, sharpen whichever distributor exists rather than
   opening a twin.
   A new distributor opens as a container with each slice as an uncut
   `[[slice]]` row in its `aco` block, as the `audit` skill's "Distributor
   hand-off" says; sharpening an existing one keeps its uncut rows. A run that
   finds nothing (a CLEAN read) closes its issue at once and needs no rows.
   A standing run, one an `[[audit]]` entry in the repository's `.aco/board.toml`
   declares, anchors as the `audit` skill's "Standing audit" bullet says (grammar
   and due rule: aco's `docs/specs/storage-pin.spec.md` and
   `docs/specs/next.spec.md`), with two exceptions: it opens its distributor
   with that bullet's command not at its start but as soon as step 1 has
   succeeded, also when the read turns out CLEAN, and its line
   `audited through <full sha>` names the analysed commit, not the trunk tip it
   reads. A CLEAN run closes
   that issue at once, so the anchor stays. A standing run
   always opens a new labelled distributor, never sharpens the last one (aco
   anchors on the newest issue with the label, so the old sha would keep the
   entry due), and folds the still-open rows of the previous one into it or names
   it. A CLEAN
   read closes the issue the run itself opened (a standing run) or sharpened (a
   run outside a standing entry, which opens none for a CLEAN read).
4. **Cut slices** in corridor size, one owner each, and dispatch them one at a
   time from the distributor. A finding becomes its own issue only when it is
   dispatched.
5. **Re-measure main after every landing** while the distributor is open — the
   default quality gate does not (three green-merged
   landings added 16 findings on main unnoticed).

## The four classes

Illustrated with a first run on a repository with over a hundred open Sonar
issues and a measurement pull request.

- **(a) Noise an exclusion removes** — mockups, vendored assets, generated
  artefacts, fixtures: trees the rules were never written for. Action: one
  `sonar-project.properties` with `sonar.exclusions`; a code change, so it is a
  slice. *Example: over a third of the findings sat under `docs/`, most of them
  accessibility smells (`Web:S6853`) in a single mockup HTML file.*
- **(b) Tried and refused** — a finding whose code route was tried and
  measured; the PR's own SonarCloud analysis is the instrument, never a guess.
  The fix failed, or fixing it is judged counterproductive. This skill never
  assigns (b) from a scan; a finding enters (b) only from a (d) slice whose PR
  analysis proves the route failed, and the head records that judgement on the
  distributor before the builder versions the exception. Action: a
  **builder** versions it as a `[[sonar.allow]]` entry in
  `quality/config.toml`, one rule in one file, with the operator's ruling —
  never a SonarCloud UI won't-fix, a `NOSONAR` comment or a
  `sonar.issue.ignore.multicriteria` line in `sonar-project.properties`.
  quality's `docs/sonar.md` owns the entry's form and the rules dropped in every
  file. The reason also goes on the distributor. *Example: `shell:S8541` in a
  packaged project ([rules by language](references/rules-by-language.md)).*
- **(c) Frozen code** — code built ahead of its caller (code policy rule: frozen,
  not deleted; no hardening, no new tests). Action: the finding **stays open**,
  named against the item that will delete or pull that code, so the scanner
  stops being asked the question the board already owns. *Example:
  `pythonsecurity:S8707` in an adapter module.*
- **(d) Real and small** — the scanner is right and the fix is cheap. Action:
  one slice per owning module; the first (d) slice is the measurement; the
  rest are cut after it. *Example:
  `python:S5863`, six self-comparing assertions under one test directory.*

## Results: what the SonarCloud analyzers accept

### Marker grammar

No `NOSONAR` comment in any language: a refused finding is class (b). A ruff
`# noqa` keeps the form quality's `docs/rules.md` owns; a comma in its reason
raises `python:S7632` while the "SonarCloud Code Analysis" check still passes,
and only the repository's own findings step catches it.

### API access

A scoped `api/issues/search` answers HTTP 200 with `total: 0` and no `errors`
field whenever it was asked about nothing: a private project read without a
credential, a branch never analysed, a pull request number that does not exist,
a mistyped component key. `api/measures/component` under the **same scope**
answers 404 for each, so it is the scope proof, and **a query that answered
about nothing must never read as clean.** `api/components/show` cannot stand in,
because it is unscoped and resolves while the scope names nothing, nor can
`api/authentication/validate`, which answers `valid: true` anonymously.

**A derived scope is encoded into the query, never interpolated into it.** A
branch name may carry a `+`, which a query string decodes as a space, or a `%`
that starts no valid escape: `api/measures/component` answered such a scope 200
with the project's measures, so the proof passes while the search drops the
scope it could not read.

The legacy `statuses` parameter drops an issue a person accepts or marks false
positive, so every query asks by `issueStatuses`. `issues/search` cannot answer
for security hotspots at all, so "zero open findings" excludes a class that a
person can also silence in the interface.

A **skipped job** reads clean past every proof: where a fork pull request has no
token, nothing is analysed or asserted, and a skipped check does not block, even
where the gate is required. A fork's code is measured when it runs from a branch
in the repository.

A project's SonarCloud visibility is its own: it follows the GitHub repository
only when SonarCloud auto-creates the project, and either can change afterwards.

### Reading a pull request's own new findings without a token

A builder without a SonarCloud token reads the findings its own pull request
introduced from the GitHub check-run annotations, with its GitHub credential.
Zero annotations mean no new finding, never a clean project. The route, its
guards and its limits: [references/pr-annotation.md](references/pr-annotation.md).

### Last resort, and it writes: a whole tree's findings when the branch scope is refused

Land the change and re-measure main (step 5) first. Only when the answer must
exist before the landing, on a pull request you own, does a local scan replace
that pull request's analysis and decorations. Costs, command and refusals:
[references/write-route.md](references/write-route.md).

### Language rules

Cleared and refused fixes measured per analyzer (Python `S8705`/`S8786`, shell
`S8541`): [references/rules-by-language.md](references/rules-by-language.md).

## The distributor issue

One issue, this shape:

```text
Metrics: ncloc <n> | bugs <n> | vulnerabilities <n> | hotspots <n> |
         smells <n> | duplication <n>% (<n> blocks) | ratings R<x>/S<x>/M<x>
         + CodeQL open alerts <n>              (pulled <date>)

| Class | Rules | Count | Example (file:line) | Action | Owner |
```

Below the table: the slices in corridor size with their done-when, and the
standing rulings, which every review of a Sonar finding inherits:

- The quality gate applies to **new code only** ("Clean as You Code"). The
  rating of the legacy is never chased; a legacy rating of D is a measurement,
  not a defect list.
- SonarCloud and CodeQL are **not required checks** until a measurement week
  has compared them against the repository's own gates. Until then, a gate red
  on a finding whose code route was tried and refused (its exception lands in
  the same PR) is not a merge blocker; a gate red on a finding whose code
  route was never tried is one: try the code route first.
- A review of a Sonar finding **needs the project context** — the owning item,
  the rulings, the frozen-code list. A finding reviewed without it is mostly
  rejection ware, and the reviewer will argue with the rule instead of the code.
- The quality gate checks **ratings, not counts**: a PR can merge green while
  adding findings — three landings added 16 unnoticed.
  The control is a CI step in the sonar job, after the scan, that fails on a new
  finding. That logic is owned once, by the reusable workflow
  overnightworks/quality publishes at `.github/workflows/gate.yml`: its `sonar`
  job scans and then runs `quality sonar findings` on the run's own analysis,
  red on new findings on a pull request (legacy findings are counted, and
  `[gate] legacy` decides) and on any open finding on the default branch, and
  its `verdict` job judges that job.
  A repository on the CI scanner **calls** that workflow and copies nothing.
  quality's README (sections `gate.yml` and `quality sonar findings`) owns the
  caller form, the token and the `sonar-project.properties` it needs;
  `overnightworks/marketplace`'s `.github/workflows/ci.yml` (job `quality`)
  shows one caller, abridged here (the full form also grants
  `permissions: contents: read, actions: read`, without which the run fails at
  startup, and runs with `if: always()`):

  ```yaml
  quality:
    uses: overnightworks/quality/.github/workflows/gate.yml@<commit sha> # v<tag>
    secrets:
      SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
  ```

  The pin is an **exact commit SHA, never a tag or a branch**: a mutable
  reference on the step that guards security findings is both a supply-chain
  hole — whoever can move the ref runs code in every consumer's job — and a
  silent change of what the gate asserts, which is the one thing a gate may
  never do quietly. Write the version beside it as a comment, the way the
  fleet pins every other action. A distributor's Done when names the caller
  job and the repository's `sonar-project.properties`, not a copied script.
  A floor stronger than the server gate's new-code judgement — zero open
  findings, a coverage fail-under — lives in the repository's own tooling, so a
  green build is evidence only once you know what that repository asserts.

## Cadence and closing

Re-run with the scheduled agent audit (weekly), and after any onboarding of a
new repository. A run outside a standing entry updates the existing
distributor's metrics line and class table rather than opening a second one; a
standing run follows step 3 of the Procedure. The distributor closes when every
finding is landed, folded into an owning item, or retired. If a run finds
no group outside classes (b) and (c) and both scanners were read (Sonar scope
proven, CodeQL configured), output `SCANNERS QUIET` and update only the metrics
line. A scanner that was not read makes the run unfinished, never quiet: say
which one and why.
