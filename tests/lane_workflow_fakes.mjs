// The programs a lane run finds in place of the real ones (git, gh, aco, quality, Claude Code's plugin list) and what a test's scenario makes them answer.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Stand-ins for the programs the printer runs, steered by environment variables the harness sets for the child only.
const FAKE_GIT = `#!/bin/sh
case "$1 $2" in
  "push origin") [ -z "$FAKE_PUSH_ERROR" ] || { printf '%s\\n' "$FAKE_PUSH_ERROR" >&2; exit 1; }; : > "$0.pushed" ;;
  "rev-parse --verify") [ "$FAKE_RESOLVE_CODE" = 0 ] || { printf 'fatal: Needed a single revision\\n' >&2; exit "$FAKE_RESOLVE_CODE"; }; full=\${3%'^{commit}'}; [ "$full" != HEAD ] || full=$FAKE_HEAD; while [ \${#full} -lt 40 ]; do full=\${full}0; done; printf '%s\\n' "$full" ;;
  "rev-parse HEAD") [ "$FAKE_HEAD_CODE" = 0 ] || { printf 'fatal: bad revision\\n' >&2; exit "$FAKE_HEAD_CODE"; }; printf '%s\\n' "$FAKE_HEAD" ;;
  "branch --show-current") [ "$FAKE_BRANCH_CODE" = 0 ] || { printf 'fatal: not a git repository\\n' >&2; exit "$FAKE_BRANCH_CODE"; }; cat "$0.attached" 2>/dev/null || printf '%s\\n' "$FAKE_BRANCH" ;;
  "checkout -B") [ "$FAKE_ATTACH_CODE" = 0 ] || { printf 'fatal: unable to checkout\\n' >&2; exit "$FAKE_ATTACH_CODE"; }; printf '%s\\n' "$3" > "$0.attached" ;;
  "rev-parse --show-toplevel") printf '%s\\n' "$FAKE_TOPLEVEL" ;;
  "rev-parse --path-format=absolute") printf '%s\\n' "$FAKE_COMMON_DIR" ;;
  "rev-parse HEAD^@") printf '%s\\n' "$FAKE_PARENTS" ;;
  "rev-parse HEAD^{tree}") printf '%s\\n' "$FAKE_TREE" ;;
  "merge-tree --write-tree") printf '%s\\n' "$FAKE_MERGE_TREE"; [ "$LC_ALL" = C ] && failure=$FAKE_MERGE_TREE_ERROR || failure=\${FAKE_MERGE_TREE_ERROR_LOCALIZED:-$FAKE_MERGE_TREE_ERROR}; [ -z "$failure" ] || printf '%s\\n' "$failure" >&2; exit "$FAKE_MERGE_TREE_CODE" ;;
  "-c core.quotePath=false") case "$3" in merge-tree) printf '%s\\n' "$FAKE_MERGE_TREE"; exit "$FAKE_MERGE_TREE_CODE" ;; log) printf '%s' "$FAKE_MERGE_PATHS" ;; esac ;;
  "log -p") for last; do :; done; case "$last" in *..HEAD) [ -z "$FAKE_TOUCHED" ] || printf -- '-removed in the range\\n' ;; *) printf '%s\\n' "$FAKE_TOUCHED" | grep -qxF -- "$last" && printf -- '-removed in %s\\n' "$last" ;; esac ;;
  "merge-base --is-ancestor") case "$3" in refs/heads/*) exit "$FAKE_DESCENDS_CODE" ;; HEAD) exit "$FAKE_BEHIND_CODE" ;; esac; exit "$FAKE_MAIN_CODE" ;;
  "rev-parse origin/"*) printf '%s\\n' "$FAKE_REMOTE" ;;
esac
`
// A fake program counts its calls in a file beside itself; while FAKE_NETWORK_ERROR is set it prints that error (and FAKE_NETWORK_STDOUT on stdout) and fails its first FAKE_NETWORK_FAILS calls made while it is set (calls of steps without it count only in the total), or every call for 'always'.
const NETWORK_DOWN = `calls=$(( $(cat "$0.calls" 2>/dev/null || echo 0) + 1 )); echo "$calls" > "$0.calls"
[ -z "$FAKE_NETWORK_ERROR" ] || { down_calls=$(( $(cat "$0.down-calls" 2>/dev/null || echo 0) + 1 )); echo "$down_calls" > "$0.down-calls"; }
if [ -n "$FAKE_NETWORK_ERROR" ] && { [ "$FAKE_NETWORK_FAILS" = always ] || [ "$down_calls" -le "$FAKE_NETWORK_FAILS" ]; }; then [ -z "$FAKE_NETWORK_STDOUT" ] || printf '%s\\n' "$FAKE_NETWORK_STDOUT"; printf '%s\\n' "$FAKE_NETWORK_ERROR" >&2; exit 1; fi
`
// api -i --silent is the wait step's probe of a quota (user for core, graphql) and counts apart from the other calls, a round starting with the core probe: the first FAKE_RATE_EXHAUSTED_CALLS rounds, but for the first FAKE_RATE_OPEN_ROUNDS of them, refuse the core probe with nothing remaining and its reset
// FAKE_RATE_RESET_IN seconds ahead; FAKE_RATE_GRAPHQL_REFUSED refuses the graphql probe the way GitHub does, with HTTP 200 and an error; FAKE_RATE_RETRY_AFTER is the retry-after header of a refused probe;
// FAKE_RATE_ERROR fails a probe with that error and no headers.
// run view logs its arguments in a file beside the fake and prints the file FAKE_RUN_LOG, or fails with FAKE_RUN_VIEW_CODE.
export const FAKE_GH = `#!/bin/sh
if [ "$1 $2 $3" = "api -i --silent" ]; then
  [ -z "$FAKE_RATE_ERROR" ] || { printf '%s\\n' "$FAKE_RATE_ERROR" >&2; exit 1; }
  rounds=$(cat "$0.rate-calls" 2>/dev/null || echo 0); quota=graphql; status='200 OK'; remaining=5000; refusal=
  if [ "$4" = user ]; then
    quota=core; rounds=$(( rounds + 1 )); echo "$rounds" > "$0.rate-calls"
    if [ "$rounds" -gt "$FAKE_RATE_OPEN_ROUNDS" ] && [ "$rounds" -le "$FAKE_RATE_EXHAUSTED_CALLS" ]; then status='403 Forbidden'; remaining=0; refusal='gh: API rate limit exceeded for user ID 1. (HTTP 403)'; fi
  elif [ -n "$FAKE_RATE_GRAPHQL_REFUSED" ]; then
    remaining=0; refusal='gh: API rate limit already exceeded for user ID 1.'
  fi
  printf 'HTTP/2.0 %s\\nX-Ratelimit-Remaining: %s\\nX-Ratelimit-Reset: %s\\nX-Ratelimit-Resource: %s\\n' "$status" "$remaining" "$(( $(date +%s) + FAKE_RATE_RESET_IN ))" "$quota"
  [ -z "$refusal" ] || [ -z "$FAKE_RATE_RETRY_AFTER" ] || printf 'Retry-After: %s\\n' "$FAKE_RATE_RETRY_AFTER"
  printf '\\n'
  [ -z "$refusal" ] || { printf '%s\\n' "$refusal" >&2; exit 1; }
  exit 0
fi
${NETWORK_DOWN}fail() { printf '%s\\n' "$2" >&2; exit "$1"; }
case "$1 $2" in
  "run list") [ "$FAKE_RUNLIST_CODE" = 0 ] || fail "$FAKE_RUNLIST_CODE" "$FAKE_RUNLIST_ERROR"; printf '%s' "$FAKE_RUNLIST" ;;
  "run view") printf '%s\\n' "$*" >> "$0.run-view"; [ "$FAKE_RUN_VIEW_CODE" = 0 ] || fail "$FAKE_RUN_VIEW_CODE" "\${FAKE_RUN_VIEW_ERROR-HTTP 410: logs expired}"; cat "$FAKE_RUN_LOG" ;;
  "pr checks") [ "$FAKE_CHECKS_CODE" = 0 ] || fail "$FAKE_CHECKS_CODE" "$FAKE_CHECKS_ERROR"; printf '%s' "$FAKE_CHECKS" ;;
  "pr list") [ "$FAKE_LIST_CODE" = 0 ] || fail "$FAKE_LIST_CODE" "$FAKE_LIST_ERROR"; printf '%s' "$FAKE_OPEN_PULLS" ;;
  "pr create") [ "$FAKE_CREATE_CODE" = 0 ] || fail "$FAKE_CREATE_CODE" "$FAKE_CREATE_ERROR"; printf '%s\\n' "$*" >> "$0.created"; while [ $# -gt 0 ]; do [ "$1" != --body-file ] || cp "$2" "$0.body"; shift; done; printf 'https://github.com/o/r/pull/%s%s\\n' "$FAKE_CREATED_PULL" "$FAKE_CREATE_SUFFIX" ;;
  "api --method") [ "$FAKE_PATCH_CODE" = 0 ] || fail "$FAKE_PATCH_CODE" "$FAKE_PATCH_ERROR"; printf '%s\\n' "$*" >> "$0.patched"; cp "\${6#body=@}" "$0.patched-body"; printf '%s\\n' "\${4##*/}" ;;
  "api repos/"*) [ "$4" != '.head.sha, .merge_commit_sha, .base.repo.full_name' ] || { [ -z "$FAKE_MERGED_HEAD_ERROR" ] || fail 1 "$FAKE_MERGED_HEAD_ERROR"; printf '%s\\n' "\${FAKE_MERGED_HEAD:-$FAKE_PR_HEAD}" "$FAKE_MERGE_COMMIT" "$FAKE_REPOSITORY"; exit 0; }
    [ "$4" != .body ] || { [ "$FAKE_ITEM_CODE" = 0 ] || fail "$FAKE_ITEM_CODE" "$FAKE_ITEM_ERROR"; printf '%s\\n' "$FAKE_ITEM_BODY"; exit 0; }
    [ "$4" != .title ] || { [ "$FAKE_ITEM_CODE" = 0 ] || fail "$FAKE_ITEM_CODE" "$FAKE_ITEM_ERROR"; printf '%s\\n' "$FAKE_ITEM_TITLE"; exit 0; }
    case "$2" in
    */rules/branches/main) [ "$FAKE_RULES_CODE" = 0 ] || fail "$FAKE_RULES_CODE" "$FAKE_RULES_ERROR"; printf '%s' "$FAKE_RULES" ;;
    */pulls/*/files) [ "$FAKE_CHANGED_CODE" = 0 ] || fail "$FAKE_CHANGED_CODE" "$FAKE_CHANGED_ERROR"; printf '%s' "$FAKE_FILES" ;;
    */pulls/[0-9]*) [ "$FAKE_VIEW_CODE" = 0 ] || fail "$FAKE_VIEW_CODE" "$FAKE_VIEW_ERROR"; printf '{"baseRefName":"main","baseRepo":"o/n","headRefOid":"%s"}' "$FAKE_PR_HEAD" ;;
    */commits/main/check-runs) printf '%s' "$FAKE_BASE_RUNS" ;;
    *) fail 1 "unexpected gh api path $2" ;;
  esac ;;
  *) fail 1 "unexpected gh call $*" ;;
esac
`
// quality merge logs its argument list in a file beside the fake, prints a row on stdout, prints FAKE_DOOR_ERROR on stderr and exits FAKE_DOOR_CODE, or sleeps FAKE_DOOR_SLEEP seconds first; without --dry-run it prints REAL DOOR and exits 99, as a door that merged.
export const FAKE_QUALITY = `#!/bin/sh
printf '%s\\n' "$*" >> "$0.door"
case " $* " in *" --dry-run "*) ;; *) printf 'REAL DOOR\\n'; exit 99 ;; esac
[ -z "$FAKE_DOOR_SLEEP" ] || exec sleep "$FAKE_DOOR_SLEEP"
printf 'row: a stdout row the lane never reads\\n'
[ -z "$FAKE_DOOR_ERROR" ] || printf '%s\\n' "$FAKE_DOOR_ERROR" >&2
exit "$FAKE_DOOR_CODE"
`
// aco's `--json` success answer of a begin or an add (its docs/specs/lane-record.spec.md, LANREC-69), as a relay agent that ran aco itself prints it; the fake aco prints the same shape with its item and run substituted.
export const acoAnswer = (reason, runId, item = 1) => JSON.stringify({ ok: true, reason, item, branch: null, run: runId, ...(reason.endsWith('added') ? { stored: 1 } : { follows: true }) })
// recording add logs its arguments in a file beside the fake, prints FAKE_RECORDING_OUTPUT and exits 0, or prints FAKE_RECORDING_ERROR and exits 2, as aco does.
// aco lane-record reads no network: begin and add log their arguments in a file beside the fake, an add under a run id already added answers already_added, and
// FAKE_BEGIN_ERROR and FAKE_ADD_ERROR make them refuse, as aco does, with the exit code FAKE_REFUSAL_CODE (124 as the relay's timeout does); FAKE_BEGIN_ANSWER is a begin's success answer; a refusal prints aco's `--json` object with the reason token FAKE_REFUSAL_REASON beside the error line, but a timeout prints none.
// The begin and its retry are two relay agents, so each takes its own scenario. An add refuses only once FAKE_ADDS_BEFORE_ADD_REFUSAL adds are logged, and for FAKE_ADD_REFUSALS adds,
// and FAKE_LATER_BEGIN_ERROR makes a begin refuse once FAKE_ADDS_BEFORE_REFUSAL adds are logged; show prints FAKE_SHOW_OUTPUT with the run id of the logged begin in place of @RUN@, or fails with FAKE_SHOW_CODE and FAKE_SHOW_ERROR.
export const FAKE_ACO = `#!/bin/sh
logged() { printf '%s\\n' "$*" >> "$0.lane-record"; }
refuse() { logged "$@"; [ -z "$FAKE_REFUSAL" ] || { printf '%s\\n' "$FAKE_REFUSAL" >&2; [ "$FAKE_REFUSAL_CODE" = 124 ] || printf '{"ok": false, "reason": "%s", "message": "%s"}\\n' "$FAKE_REFUSAL_REASON" "$FAKE_REFUSAL"; exit "$FAKE_REFUSAL_CODE"; }; }
answered() { printf '%s\\n' "$1" | sed "s/@RUN@/$3/;s/\\"item\\":0/\\"item\\":$2/"; }
case "$1 $2" in
  "check "*) printf '%s\\n' "$*" >> "$0.checked"; [ -z "$FAKE_CHECK_ERROR" ] || { printf '%s\\n' "$FAKE_CHECK_ERROR" >&2; exit 2; }; [ -z "$FAKE_CHECK_OUTPUT" ] || printf '%s\\n' "$FAKE_CHECK_OUTPUT"; exit 0 ;;
  "lane-record begin") FAKE_REFUSAL=$FAKE_BEGIN_ERROR; [ -z "$FAKE_LATER_BEGIN_ERROR" ] || [ "$(cat "$0.lane-record" 2>/dev/null | grep -c '^lane-record add ')" -lt "$FAKE_ADDS_BEFORE_REFUSAL" ] || FAKE_REFUSAL=$FAKE_LATER_BEGIN_ERROR; refuse "$@"; run=$(printf '%s\\n' "$*" | sed -n 's/.* --run \\([0-9a-f-]*\\).*/\\1/p'); [ -n "$FAKE_BEGIN_ANSWER" ] && printf '%s\\n' "$FAKE_BEGIN_ANSWER" || answered '${acoAnswer('begun', '@RUN@', 0)}' "$3" "$run"; exit 0 ;;
  "lane-record show") [ "$FAKE_SHOW_CODE" = 0 ] || { printf '%s\\n' "$FAKE_SHOW_ERROR" >&2; exit "$FAKE_SHOW_CODE"; }; run=$(sed -n 's/.* --run \\([0-9a-f-]*\\).*/\\1/p' "$0.lane-record" | tail -1); printf '%s' "$FAKE_SHOW_OUTPUT" | sed "s/@RUN@/$run/g"; exit 0 ;;
  "land "*) printf '%s\\n' "$*" >> "$0.land"; [ -z "$FAKE_LAND_SLEEP" ] || sleep "$FAKE_LAND_SLEEP"; [ "$FAKE_PR_HEAD" = "$4" ] || { printf 'ERROR: pull request head %s is not the pinned %s\\n' "$FAKE_PR_HEAD" "$4" >&2; exit 2; }; printf '%s\\n' "$FAKE_LAND_OUTPUT"; exit "$FAKE_LAND_CODE" ;;
  "item show") [ "$3" != "$FAKE_PARENT" ] || { [ -z "$FAKE_PARENT_ERROR" ] || { printf '%s\\n' "$FAKE_PARENT_ERROR" >&2; exit 2; }; printf '%s\\n' "$FAKE_PARENT_SHOW"; exit 0; }; [ -z "$FAKE_ITEM_SHOW_ERROR" ] || { printf '%s\\n' "$FAKE_ITEM_SHOW_ERROR" >&2; exit 2; }; printf '{"ok":true,"reason":"shown","state":"%s","parent":%s}\\n' "$FAKE_ITEM_STATE" "$FAKE_PARENT_JSON"; exit 0 ;;
  "item edit") [ -z "$FAKE_NOW_ERROR" ] || { printf '%s\\n' "$FAKE_NOW_ERROR" >&2; exit 2; }; grep -qxF -- "$3 $5" "$0.now" 2>/dev/null || printf '%s %s\\n' "$3" "$5" >> "$0.now"; exit 0 ;;
  "recording add") printf '%s\\n' "$*" >> "$0.recording"; [ -z "$FAKE_RECORDING_ERROR" ] || { printf '%s\\n' "$FAKE_RECORDING_ERROR" >&2; exit 2; }; printf '%s\\n' "$FAKE_RECORDING_OUTPUT"; exit 0 ;;
  "lane-record add") FAKE_REFUSAL=$FAKE_ADD_ERROR; adds=$(cat "$0.lane-record" 2>/dev/null | grep -c '^lane-record add '); { [ "$adds" -ge "$FAKE_ADDS_BEFORE_ADD_REFUSAL" ] && [ "$adds" -lt $((FAKE_ADDS_BEFORE_ADD_REFUSAL + FAKE_ADD_REFUSALS)) ]; } || FAKE_REFUSAL=; refuse "$@"; run=$(printf '%s\\n' "$*" | sed -n 's/.* --run \\([0-9a-f-]*\\).*/\\1/p'); [ "$(grep -c "^lane-record add .* --run $run " "$0.lane-record")" -gt 1 ] && answered '${acoAnswer('already_added', '@RUN@', 0)}' "$3" "$run" || answered '${acoAnswer('added', '@RUN@', 0)}' "$3" "$run"; exit 0 ;;
esac
${NETWORK_DOWN}[ -z "$FAKE_BRIEF_ERROR" ] || printf '%s\\n' "$FAKE_BRIEF_ERROR" >&2
printf '%s' "$FAKE_BRIEF_OUTPUT"
[ -z "$FAKE_BRIEF_ERROR" ]
`
export const installFake = (directory, program, script) => fs.writeFileSync(path.join(directory, program), script, { mode: 0o755 })

// A directory holding every fake program, for the front of a run's PATH.
export const installFakePrograms = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-fake-'))
  const programs = { git: FAKE_GIT, aco: FAKE_ACO, gh: FAKE_GH, quality: FAKE_QUALITY }
  Object.entries(programs).forEach(([program, script]) => installFake(directory, program, script))
  return directory
}

// What a fake command wrote into a file beside itself, or null.
export const fakeFile = (fakeBin, name) => fakeBin && fs.existsSync(path.join(fakeBin, name)) ? fs.readFileSync(path.join(fakeBin, name), 'utf8') : null
// The lines a fake command appended to its log, or none.
export const loggedLines = (fakeBin, name) => fakeFile(fakeBin, name)?.trim().split('\n') ?? []

const headEnvironment = (scenario, newestTip, branch) => ({
  FAKE_HEAD: scenario.head ?? newestTip, FAKE_BRANCH: scenario.branch ?? branch, FAKE_BRANCH_CODE: scenario.branch_code ?? 0,
  FAKE_REMOTE: scenario.remote_tip ?? scenario.head ?? newestTip,
  FAKE_HEAD_CODE: scenario.head_code ?? 0, FAKE_PARENTS: (scenario.parents ?? []).join('\n'),
  FAKE_MAIN_CODE: scenario.main_code ?? 0, FAKE_DESCENDS_CODE: scenario.descends_code ?? 0,
  FAKE_BEHIND_CODE: scenario.behind_code ?? 1, FAKE_ATTACH_CODE: scenario.attach_code ?? 0,
})
const mergeTreeEnvironment = (scenario) => ({
  FAKE_TREE: scenario.tree ?? 'a1a1a1a1', FAKE_MERGE_TREE: scenario.merge_tree ?? scenario.tree ?? 'a1a1a1a1',
  FAKE_MERGE_TREE_CODE: scenario.merge_tree_code ?? 0, FAKE_MERGE_TREE_ERROR: scenario.merge_tree_error ?? '',
  FAKE_MERGE_TREE_ERROR_LOCALIZED: scenario.merge_tree_error_localized ?? '',
  FAKE_TOUCHED: (scenario.touched_paths ?? []).join('\n'), FAKE_MERGE_PATHS: (scenario.merge_paths ?? []).join('\n'),
})
const recordEnvironment = (scenario) => ({
  FAKE_BEGIN_ERROR: scenario.begin_error ?? '', FAKE_BEGIN_ANSWER: scenario.begin_answer ?? '',
  FAKE_REFUSAL_CODE: scenario.refusal_code ?? 2, FAKE_REFUSAL_REASON: scenario.refusal_reason ?? 'unavailable',
  FAKE_ADD_ERROR: scenario.add_error ?? '',
  FAKE_RECORDING_ERROR: scenario.recording_error ?? '', FAKE_RECORDING_OUTPUT: scenario.recording_output ?? STORED_DIGEST,
  FAKE_SHOW_CODE: scenario.show_code ?? 0, FAKE_SHOW_ERROR: scenario.show_error ?? '',
  FAKE_RESOLVE_CODE: scenario.resolve_code ?? 0,
})
// The fake git's answers to the checkout's top-level directory and common git directory.
const checkoutEnvironment = (scenario) => ({ FAKE_TOPLEVEL: scenario.toplevel ?? '', FAKE_COMMON_DIR: scenario.common_dir ?? '' })
// The fake aco's answers to a landing and to the reads and the write that follow it: aco land's output and exit code (land_sleep: seconds it takes), the head and merge commit GitHub holds for the merged pull request (merged_head, or merged_head_error), the lane item's state and parent (null: none) and the parent's next line, and the refusals of the item read, the parent read and the append to its now.
export const MERGE_SHA = '5'.repeat(40)
const landEnvironment = (scenario) => {
  const parent = scenario.parent === undefined ? 'aco-parent' : scenario.parent
  const parentNext = scenario.parent_next ?? 'Dispatch #9.'
  return {
    FAKE_LAND_OUTPUT: scenario.land_output ?? `freed: #7 and #8\nnext: #7\nmerged: ${MERGE_SHA}`,
    FAKE_LAND_CODE: scenario.land_code ?? 0, FAKE_LAND_SLEEP: scenario.land_sleep ?? '',
    FAKE_PARENT: parent ?? '', FAKE_PARENT_JSON: JSON.stringify(parent),
    FAKE_PARENT_SHOW: JSON.stringify({ ok: true, reason: 'shown', state: 'open', body: 'now = "x"', next: parentNext }),
    FAKE_ITEM_STATE: scenario.item_state ?? 'closed',
    FAKE_PARENT_ERROR: scenario.parent_error ?? '', FAKE_NOW_ERROR: scenario.now_error ?? '',
    FAKE_ITEM_SHOW_ERROR: scenario.item_show_error ?? '',
    FAKE_MERGE_COMMIT: MERGE_SHA, FAKE_REPOSITORY: 'acme/child',
    FAKE_MERGED_HEAD: scenario.merged_head ?? '', FAKE_MERGED_HEAD_ERROR: scenario.merged_head_error ?? '',
  }
}
// The fake gh's answer to a read of the item body.
const itemEnvironment = (scenario) => ({ FAKE_ITEM_BODY: scenario.item_body ?? '', FAKE_ITEM_CODE: scenario.item_code ?? 0, FAKE_ITEM_ERROR: scenario.item_error ?? '' })
// The fake gh's and aco's answers to the open step: the item title, the open pull requests of the branch (open_pulls: their numbers), the number a created pull request gets and the refusals of each call.
export const OPENED_PULL = 2
const pullEnvironment = (scenario) => ({
  FAKE_ITEM_TITLE: scenario.item_title ?? 'The item title',
  FAKE_OPEN_PULLS: JSON.stringify((scenario.open_pulls ?? []).map(number => ({ number }))),
  FAKE_LIST_CODE: scenario.list_code ?? 0, FAKE_LIST_ERROR: scenario.list_error ?? '',
  FAKE_CREATE_CODE: scenario.create_code ?? 0, FAKE_CREATE_ERROR: scenario.create_error ?? '',
  FAKE_CREATED_PULL: scenario.created_pull ?? OPENED_PULL, FAKE_CREATE_SUFFIX: scenario.create_suffix ?? '',
  FAKE_CHECK_ERROR: scenario.check_error ?? '', FAKE_CHECK_OUTPUT: scenario.check_output ?? '',
  FAKE_PATCH_CODE: scenario.patch_code ?? 0, FAKE_PATCH_ERROR: scenario.patch_error ?? '',
})
// The fake quality's answer to the dry run of the merge door: refused (exit 1) without an error line unless the caller gives the exit code and error line.
export const doorEnvironment = ({ code = 1, error = '' } = {}) => ({ FAKE_DOOR_CODE: code, FAKE_DOOR_ERROR: error })
// What `aco brief --json` prints: the claim (a scenario's `claim: null` is a lane without a live one) and its touched surfaces, an empty list for a lane that touches none (a scenario's undefined `touched_surfaces` leaves the key off, as an older aco does).
const briefOutput = (scenario) => JSON.stringify({ claim: 'claim' in scenario ? scenario.claim : { role: 'builder' }, touched_surfaces: 'touched_surfaces' in scenario ? scenario.touched_surfaces : [] })

// The changed files as the pull request's files listing pages them, 100 to a page.
const changedFilePages = (files = []) => Array.from({ length: Math.ceil(files.length / 100) }, (_, page) => files.slice(page * 100, page * 100 + 100).map(filename => ({ filename })))

// What the fake `gh run view --log` prints: the log of a red job on the base tip, none without a scenario log.
const baseLogEnvironment = (text, fakeBin) => {
  if (text === undefined) return {}
  const file = path.join(fs.mkdtempSync(path.join(fakeBin, 'lane-base-log-')), 'log')
  fs.writeFileSync(file, text)
  return { FAKE_RUN_VIEW_CODE: 0, FAKE_RUN_LOG: file }
}

// The scenario key, the variable of the fake gh it steers and the value of a scenario that leaves the key out.
const GH_ANSWERS = [
  ['view_code', 'FAKE_VIEW_CODE', 0], ['view_error', 'FAKE_VIEW_ERROR', ''],
  ['checks_code', 'FAKE_CHECKS_CODE', 0], ['checks_error', 'FAKE_CHECKS_ERROR', ''],
  ['rules_code', 'FAKE_RULES_CODE', 0], ['rules_error', 'FAKE_RULES_ERROR', ''],
  ['changed_code', 'FAKE_CHANGED_CODE', 0], ['changed_error', 'FAKE_CHANGED_ERROR', ''],
  ['runlist_code', 'FAKE_RUNLIST_CODE', 0], ['runlist_error', 'FAKE_RUNLIST_ERROR', ''],
]
// The branch rules as GitHub lists them, requiring the given check contexts.
const branchRules = (contexts) => [
  { type: 'deletion' },
  { type: 'required_status_checks', parameters: { required_status_checks: contexts.map(context => ({ context })) } },
]

// The gh side of a ci-read answer: pr_head, view_code/view_error, checks (the listing), checks_code/checks_error, required
// (the contexts of the rules), rules_code/rules_error, base_runs (the base tip's check runs, one page each) and base_log (the text a red base job's log prints).
const ghEnvironment = (scenario, tip, fakeBin) => ({
  ...Object.fromEntries(GH_ANSWERS.map(([key, variable, fallback]) => [variable, scenario[key] ?? fallback])),
  FAKE_PR_HEAD: scenario.pr_head ?? tip,
  FAKE_CHECKS: JSON.stringify(scenario.checks ?? []),
  FAKE_RULES: JSON.stringify(branchRules(scenario.required ?? [])),
  FAKE_FILES: JSON.stringify(changedFilePages(scenario.changed_files)),
  FAKE_RUNLIST: JSON.stringify(scenario.head_runs ?? []),
  FAKE_BASE_RUNS: JSON.stringify((scenario.base_runs ?? []).map(run => ({ check_runs: [run] }))),
  ...baseLogEnvironment(scenario.base_log, fakeBin),
})

// The plugin list Claude Code keeps, with the installed plugin's lane.js holding the build mark of the script under test. A branch or checkout answer's installed_build sets another mark;
// null lists no installed plugin, 'none' lists one whose lane.js holds no build mark and 'outside' lists one installed beyond the plugin directory.
const installedPluginEnvironment = (scenario, fakeBin, source) => {
  const configuration = path.join(fakeBin, 'config')
  const installedUnder = scenario.installed_build === 'outside' ? [fakeBin] : [configuration, 'plugins', 'cache']
  const installed = path.join(...installedUnder, 'installed')
  fs.mkdirSync(path.join(configuration, 'plugins'), { recursive: true })
  fs.mkdirSync(path.join(installed, 'workflows'), { recursive: true })
  const mark = 'installed_build' in scenario ? scenario.installed_build : /^const LANE_BUILD = '([0-9a-f]+)'$/m.exec(source)[1]
  fs.writeFileSync(path.join(installed, 'workflows/lane.js'), ['none', 'outside'].includes(mark) ? 'const NOTHING = 1\n' : `const LANE_BUILD = '${mark}'\n`)
  const plugins = mark === null ? {} : { 'atelier@atelier': [{ installPath: installed }] }
  fs.writeFileSync(path.join(configuration, 'plugins/installed_plugins.json'), JSON.stringify({ plugins }))
  return { CLAUDE_CONFIG_DIR: configuration }
}

const transportEnvironment = (scenario) => ({
  FAKE_LATER_BEGIN_ERROR: scenario.later_begin_error ?? '', FAKE_ADDS_BEFORE_REFUSAL: scenario.adds_before_refusal ?? 1,
  FAKE_ADDS_BEFORE_ADD_REFUSAL: scenario.adds_before_add_refusal ?? 0, FAKE_ADD_REFUSALS: scenario.add_refusals ?? 1000,
  FAKE_PUSH_ERROR: scenario.push_error ?? '', FAKE_BRIEF_ERROR: scenario.brief_error ?? '',
  FAKE_NETWORK_ERROR: scenario.network_error ?? '', FAKE_NETWORK_STDOUT: scenario.network_stdout ?? '',
  FAKE_NETWORK_FAILS: scenario.network_fails ?? 1,
})
const rateLimitEnvironment = (scenario) => ({
  FAKE_RATE_EXHAUSTED_CALLS: scenario.rate_exhausted_calls ?? 0, FAKE_RATE_OPEN_ROUNDS: scenario.rate_open_rounds ?? 0,
  FAKE_RATE_RESET_IN: scenario.rate_reset_in ?? 600, FAKE_RATE_ERROR: scenario.rate_error ?? '',
  FAKE_RATE_GRAPHQL_REFUSED: scenario.rate_graphql_refused ?? '', FAKE_RATE_RETRY_AFTER: scenario.rate_retry_after ?? '',
})

// The runs the lane run has stored so far, as aco lists them: each add of the fake aco's log with the record it stored.
const storedBefore = (fakeBin, writtenRecords) => {
  const adds = loggedLines(fakeBin, 'aco.lane-record').filter(line => line.startsWith('lane-record add '))
  return adds.map((line, index) => {
    const words = line.split(' ')
    const valueOf = (option) => words[words.indexOf(option) + 1]
    const record = JSON.parse(writtenRecords[index] ?? writtenRecords.at(-1))
    return { run: valueOf('--run'), start_tip: null, follows: true, end_tip: valueOf('--end-tip'), ran: words.slice(words.indexOf('--ran') + 1), record }
  })
}
// The runs `aco lane-record show --json` lists for the claim: this run's own entry (the printer's run id replaces @RUN@) and the earlier runs with the review verdicts their stored records hold.
// Without a stored_runs answer, a begin's read of the claim lists the runs stored before its own.
const showOutput = (scenario, fakeBin, writtenRecords, line) => {
  const runs = scenario.stored_runs ?? [...storedBefore(fakeBin, writtenRecords), storedOwnRun()]
  return JSON.stringify({ runs }).replaceAll('@RUN@', line.match(/'([0-9a-f]{32}(?:-\d+)?)'/)?.[1] ?? '@RUN@')
}
export const storedOwnRun = (follows = true) => ({ run: '@RUN@', start_tip: null, follows, end_tip: null, ran: null, record: null })
const storedVerdictsRun = (stage, ran) => (...verdicts) => ({ run: 'earlier-run', start_tip: null, follows: true, end_tip: 'f0'.repeat(20), ran, record: { version: 1, verdicts: verdicts.map(([verdict, sha]) => ({ stage, verdict, sha })) } })
export const storedEarlierRun = storedVerdictsRun('review', ['build', 'review'])
export const storedGateRun = storedVerdictsRun('gate', ['review', 'gate'])

// The environment of one printer line: the fake programs first on the PATH, each answering as the scenario says.
export const printerEnvironment = (scenario, { fakeBin, source, line, newestTip, branch, writtenRecords }) => ({
  ...process.env,
  LC_ALL: 'de_DE.UTF-8',
  PATH: `${fakeBin}:${process.env.PATH}`,
  ...headEnvironment(scenario, newestTip, branch),
  ...mergeTreeEnvironment(scenario),
  ...checkoutEnvironment(scenario),
  ...transportEnvironment(scenario),
  ...rateLimitEnvironment(scenario),
  ...itemEnvironment(scenario),
  ...recordEnvironment(scenario),
  ...installedPluginEnvironment(scenario, fakeBin, source),
  ...landEnvironment(scenario),
  FAKE_SHOW_OUTPUT: showOutput(scenario, fakeBin, writtenRecords, line),
  ...pullEnvironment(scenario),
  ...doorEnvironment(),
  FAKE_BRIEF_OUTPUT: briefOutput(scenario),
  ...ghEnvironment(scenario, newestTip, fakeBin),
})

// The line aco prints for a stored recording: sha256: and the 64 hex digits of its bytes.
export const STORED_DIGEST = `sha256:${'ab'.repeat(32)}`
