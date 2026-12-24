// Drives the atelier lane workflow script with a stub agent runner; shared by the lane workflow tests.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { blobId } from '../scripts/build_lane.mjs'

// The generated bundle is the one script the Workflow runtime evaluates.
const LANE_BUNDLE = new URL('../plugins/atelier/workflows/lane.js', import.meta.url)
// `export ` becomes spaces, so the source keeps every character's offset.
export const laneSource = () => fs.readFileSync(LANE_BUNDLE, 'utf8').replace(/^export const meta/m, `${' '.repeat('export '.length)}const meta`)
// Puts the statements right behind the declaration in the bundle source.
const insertedAfter = (source, declaration, statements, missing) => {
  if (!source.includes(declaration)) throw new Error(missing)
  return source.replace(declaration, `${declaration}\n${statements}\n`)
}
// Makes the named part of the bundle (laneBuild, laneCi, laneRelay, laneReview, laneTest) run the given statements first, so a test can break one part.
export const partReplaced = (part, statements) => (source) => insertedAfter(source, `async function ${part}(A) {`, statements, `the bundle has no part ${part}`)
// Adds to every lane result a `probe` field holding the named values of one part, which the part's scope hides from the rest of the script.
export const resultProbed = (part, names) => ({
  transform: (source) => {
    const scope = source.indexOf(`\nconst ${part}_js = (() => {\n`)
    const exports = source.indexOf('\nreturn { ', scope)
    if (scope < 0 || exports < 0) throw new Error(`the bundle has no scope of ${part}.js`)
    const probed = `${source.slice(0, exports)}\nreturn { probed: { ${names.join(', ')} }, ${source.slice(exports + '\nreturn { '.length)}`
    return insertedAfter(probed, 'const resultInOrder = (result) => {', `  result.probe = ${part}_js.probed`, 'the bundle has no resultInOrder')
  },
})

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
  "api repos/"*) [ "$4" != '.head.sha, .merge_commit_sha' ] || { [ -z "$FAKE_MERGED_HEAD_ERROR" ] || fail 1 "$FAKE_MERGED_HEAD_ERROR"; printf '%s\\n' "\${FAKE_MERGED_HEAD:-$FAKE_PR_HEAD}" "$FAKE_MERGE_COMMIT"; exit 0; }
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
// The marker lines and the brief between them in a Codex courier prompt.
export const courierBriefOf = (prompt) => {
  const [, start, brief, end] = prompt.match(/^(BRIEF-START \S+)\n([\s\S]*)\n(BRIEF-END \S+)\n3\. /m)
  return { start, brief, end }
}

export const installFake = (directory, program, script) => fs.writeFileSync(path.join(directory, program), script, { mode: 0o755 })

// The transcript of a courier under a home of its own: the printer's cut step reads the courier's brief out of the prompt it holds.
export const writeCourierTranscript = (home, prompt, courier = 'courier') => {
  const transcript = path.join(home, `.claude/projects/p/s/subagents/workflows/w/agent-${courier}.jsonl`)
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  fs.writeFileSync(transcript, `${JSON.stringify({ message: { content: prompt } })}\n`)
}

// A relay line as one run of a copying agent edits it: the payload changes and the printed CRC stays.
export const copiedWith = (change) => (line) => {
  const [, crc, payload] = /^\{"crc":"(\w+)","v":(.*)\}$/.exec(line)
  return `{"crc":"${crc}","v":${JSON.stringify(change(JSON.parse(payload)))}}`
}
// The payload of a relay line as a tidying copier leaves it: every entry that holds a falsy leaf (null, false, 0, an empty text or an empty list) is gone, in nested objects too.
const isEmptyEntry = ([, value]) => !value || (Array.isArray(value) && value.length === 0)
export const withoutEmptyEntries = (values) => Object.fromEntries(Object.entries(values)
  .filter(entry => !isEmptyEntry(entry))
  .map(([key, value]) => [key, value && typeof value === 'object' && !Array.isArray(value) ? withoutEmptyEntries(value) : value]))
export const withoutEmpty = copiedWith(withoutEmptyEntries)
// A relay command line whose arguments a harness rewrites on purpose (the scratch directory of a courier, the nonce a scenario prints), signed again with the CRC32 of the new arguments: only a scenario's typedCommand leaves its line unsigned.
const SHELL_WORD = /'(?:[^']|'\\'')*'|[^\s']+/g
const LAUNCHER_CALL = /atelier_relay\.py [0-9a-f]{40}/g
// The values the shell hands the program for these words: single-quoted ones and bare ones.
const shellValues = (words) => words.map(word => word.startsWith("'") ? word.slice(1, -1).replaceAll("'\\''", "'") : word)
const resignedCall = (call) => {
  const [, command, tail] = /^(.*atelier_relay\.py [0-9a-f]{40} )(.*)$/s.exec(call)
  const words = tail.match(SHELL_WORD)
  const values = shellValues(words.slice(0, -1))
  return `${command}${words.slice(0, -1).join(' ')} ${zlib.crc32(values.join('\0')).toString(16).padStart(8, '0')}`
}
// A line may chain launcher calls (a courier's brief cut, then its step), each under a CRC of its own.
export const resigned = (line) => line.split(' && ').map(resignedCall).join(' && ')
// A courier's line with a test's scratch directory in place of the lane's: in every call, or in the brief cut alone where the calls after it read no file.
const inTestScratch = (line, laneScratch, scratch, cutOnly) => {
  const moved = (calls) => resigned(calls.replaceAll(`'${laneScratch}'`, `'${scratch}'`).replaceAll(`'${laneScratch}/`, `'${scratch}/`))
  const [cut, ...rest] = line.split(' && ')
  return cutOnly ? [moved(cut), ...rest].join(' && ') : moved(line)
}

// The relay command runs the plugin's launcher, which finds the printer by its git blob id in the launcher's own plugin root. A test runs the real launcher in a temporary root of its own, whose printer.py is a transformed copy of
// the real one: the lane's worktree is absent in a test and the printer's sleeps would hold the run, so the copy skips both (a line-keeping edit, so a coverage run still attributes to the true lines), and a test may change the copy further
// (printerTransform, as withConstants does). The copy has another blob id, so the command names that one.
const LAUNCHER_FILE = new URL('../plugins/atelier/bin/atelier_relay.py', import.meta.url)
const PRINTER_FILE = new URL('../plugins/atelier/lane/printer.py', import.meta.url)
const PRINTER_SEAMS = [['existing_directory(worktree)', "'.'"], ['time.sleep(slept)', '0'], ['time.sleep(LAND_POLL_INTERVAL_SECONDS)', 'time.sleep(0.01)']]
const seamed = (printer) => PRINTER_SEAMS.reduce((text, [from, to]) => {
  if (!text.includes(from)) throw new Error(`printer.py no longer holds ${from}, so the harness cannot skip it`)
  return text.replace(from, to)
}, printer)
// The launcher also searches its root's sibling directories for a printer, so the roots of one test process share a parent of their own: no root another process left behind is ever a sibling.
const printerRoots = new Map()
let printerRootsParent
process.on('exit', () => printerRootsParent && fs.rmSync(printerRootsParent, { recursive: true, force: true }))
const printerRootOf = (printerTransform) => {
  const printer = printerTransform(seamed(fs.readFileSync(PRINTER_FILE, 'utf8')))
  if (!printerRoots.has(printer)) {
    printerRootsParent ??= fs.mkdtempSync(path.join(os.tmpdir(), 'lane-printers-'))
    const directory = fs.mkdtempSync(path.join(printerRootsParent, 'lane-printer-'))
    fs.mkdirSync(path.join(directory, 'bin'))
    fs.mkdirSync(path.join(directory, 'lane'))
    fs.copyFileSync(LAUNCHER_FILE, path.join(directory, 'bin', 'atelier_relay.py'))
    fs.writeFileSync(path.join(directory, 'lane', 'printer.py'), printer)
    printerRoots.set(printer, { directory, blob: blobId(Buffer.from(printer)) })
  }
  return printerRoots.get(printer)
}
// The relay command line of a lane step as an agent runs it with the plugin's bin directory on its PATH: the real launcher finds the real printer by its blob id and runs its commands in the real worktree, which a test that holds a real repository wants.
export const realRelayCommandOf = (line) => line.replace('atelier_relay.py', fileURLToPath(LAUNCHER_FILE))
// The relay command line of a lane step as it runs against the temporary root.
export const relayCommandOf = (line, printerTransform = (text) => text) => {
  const { directory, blob } = printerRootOf(printerTransform)
  assert.ok(line.match(LAUNCHER_CALL), 'the command line calls the launcher')
  return line.replace(LAUNCHER_CALL, `python3 ${directory}/bin/atelier_relay.py ${blob}`)
}

// A CI run that measures coverage (COVERAGE_RCFILE) measures every launcher call of the temporary root: the printer server's children in the server, and a line that runs as a process of its own under `coverage run`, which writes one data file per call.
const TEMPORARY_LAUNCHER = /python3 (?=\S*\/lane-printer-[^/\s]+\/bin\/atelier_relay\.py [0-9a-f]{40} )/g
// Every launcher call of the line: a chained line's later step is measured too.
export const underCoverage = (line) => process.env.COVERAGE_RCFILE ? line.replace(TEMPORARY_LAUNCHER, 'python3 -m coverage run --parallel-mode ') : line

// A line of launcher calls on the temporary roots, each with only quoted and bare words up to its CRC and chained by `&&`, means the same to the shell and to the printer server. Every other line (a pipe, a redirection, an expansion, the real launcher) runs as a process of its own.
const PLAIN_ARGUMENTS = /^(?:(?:'(?:[^']|'\\'')*'|[\w.-]+) )+[0-9a-f]{8}$/
const servedCall = (call) => {
  for (const { directory, blob } of printerRoots.values()) {
    const launched = `python3 ${directory}/bin/atelier_relay.py ${blob} `
    const words = call.slice(launched.length)
    if (call.startsWith(launched) && PLAIN_ARGUMENTS.test(words)) return [`${directory}/lane/printer.py`, shellValues(words.match(SHELL_WORD))]
  }
  return null
}
// Python and coverage.py read their settings when they start, so a forked child has the server's: a call that sets others runs as a process of its own.
const startSettings = (env) => JSON.stringify(Object.entries(env).filter(([name]) => /^(PYTHON|COVERAGE_)/.test(name)).sort())
const servedCalls = (line, env) => {
  const calls = line.split(' && ').map(servedCall)
  return calls.includes(null) || startSettings(env) !== startSettings(process.env) ? null : calls
}

// The printer server of this test process (lane_printer_server.py), started at the first call it serves. Its answers are read synchronously through two named pipes, so a run's agents keep their order, and it ends with this process, whose exit closes its input.
const PRINTER_SERVER = fileURLToPath(new URL('./lane_printer_server.py', import.meta.url))
let printerServer
const startPrinterServer = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-server-'))
  try {
    const [requests, answers] = ['requests', 'answers'].map(name => path.join(directory, name))
    assert.equal(spawnSync('mkfifo', [requests, answers]).status, 0, 'mkfifo made no pipes for the printer server')
    // The shell opens both pipes before it runs the server, so a server that fails to start ends the first read instead of leaving it waiting.
    const shell = spawn('sh', ['-c', 'exec python3 "$0" <"$1" >"$2"', PRINTER_SERVER, requests, answers], { stdio: ['ignore', 'ignore', 'inherit'] })
    assert.ok(shell.pid, 'the printer server did not start')
    shell.unref()
    return { requests: fs.openSync(requests, 'w'), answers: fs.openSync(answers, 'r') }
  } finally {
    fs.rmSync(directory, { recursive: true })
  }
}
const askPrinterServer = (calls, cwd, env) => {
  printerServer ??= startPrinterServer()
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined).map(([name, value]) => [name, String(value)]))
  try {
    fs.writeFileSync(printerServer.requests, `${JSON.stringify({ calls, cwd, env: given })}\n`)
  } catch (error) {
    // A server that is gone takes no request; the read below ends at once and says so.
    if (error.code !== 'EPIPE') throw error
  }
  const chunks = []
  const buffer = Buffer.alloc(65536)
  do {
    const length = fs.readSync(printerServer.answers, buffer)
    if (!length) throw new Error('the printer server ended')
    chunks.push(Buffer.from(buffer.subarray(0, length)))
  } while (!chunks.at(-1).includes('\n'))
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
// A lane catches what its agents throw, so the server's failure is kept for runLane to reject with.
let printerServerFailure
const answeredByServer = (calls, cwd, env) => {
  try {
    return askPrinterServer(calls, cwd, env)
  } catch (error) {
    printerServerFailure = error
    throw error
  }
}
const editedBy = (scenario, printed) => scenario.edit ? scenario.edit(printed) : printed

// Runs a command line the way the agent does and returns what it printed (its error output when it printed nothing).
export const runCommandLine = (line, { cwd, env, shell = 'sh' }) => {
  const calls = servedCalls(line, env)
  const ran = calls ? answeredByServer(calls, cwd, env) : spawnSync(shell, ['-c', underCoverage(line)], { cwd, env, encoding: 'utf8' })
  return (ran.stdout || ran.stderr).trim()
}

const headEnvironment = (scenario, newestTip, branch) => ({
  FAKE_HEAD: scenario.head ?? newestTip, FAKE_BRANCH: scenario.branch ?? branch, FAKE_BRANCH_CODE: scenario.branch_code ?? 0, FAKE_REMOTE: scenario.remote_tip ?? scenario.head ?? newestTip,
  FAKE_HEAD_CODE: scenario.head_code ?? 0, FAKE_PARENTS: (scenario.parents ?? []).join('\n'), FAKE_MAIN_CODE: scenario.main_code ?? 0, FAKE_DESCENDS_CODE: scenario.descends_code ?? 0, FAKE_BEHIND_CODE: scenario.behind_code ?? 1, FAKE_ATTACH_CODE: scenario.attach_code ?? 0,
})
const mergeTreeEnvironment = (scenario) => ({
  FAKE_TREE: scenario.tree ?? 'a1a1a1a1', FAKE_MERGE_TREE: scenario.merge_tree ?? scenario.tree ?? 'a1a1a1a1', FAKE_MERGE_TREE_CODE: scenario.merge_tree_code ?? 0, FAKE_MERGE_TREE_ERROR: scenario.merge_tree_error ?? '', FAKE_MERGE_TREE_ERROR_LOCALIZED: scenario.merge_tree_error_localized ?? '', FAKE_TOUCHED: (scenario.touched_paths ?? []).join('\n'), FAKE_MERGE_PATHS: (scenario.merge_paths ?? []).join('\n'),
})
const gitEnvironment = (scenario, newestTip, branch) => ({ ...headEnvironment(scenario, newestTip, branch), ...mergeTreeEnvironment(scenario) })
const recordEnvironment = (scenario) => ({
  FAKE_BEGIN_ERROR: scenario.begin_error ?? '', FAKE_REFUSAL_CODE: scenario.refusal_code ?? 2, FAKE_BEGIN_ANSWER: scenario.begin_answer ?? '', FAKE_REFUSAL_REASON: scenario.refusal_reason ?? 'unavailable', FAKE_ADD_ERROR: scenario.add_error ?? '', FAKE_RECORDING_ERROR: scenario.recording_error ?? '', FAKE_RECORDING_OUTPUT: scenario.recording_output ?? STORED_DIGEST, FAKE_SHOW_CODE: scenario.show_code ?? 0, FAKE_SHOW_ERROR: scenario.show_error ?? '', FAKE_RESOLVE_CODE: scenario.resolve_code ?? 0,
})
// The fake git's answers to the checkout's top-level directory and common git directory.
const checkoutEnvironment = (scenario) => ({ FAKE_TOPLEVEL: scenario.toplevel ?? '', FAKE_COMMON_DIR: scenario.common_dir ?? '' })
// The fake aco's answers to a landing and to the reads and the write that follow it: aco land's output and exit code (land_sleep: seconds it takes), the head and merge commit GitHub holds for the merged pull request (merged_head, or merged_head_error), the lane item's state and parent (null: none) and the parent's body, and the refusals of the item read, the parent read and the append to its now.
export const MERGE_SHA = '5'.repeat(40)
const landEnvironment = (scenario) => {
  const parent = scenario.parent === undefined ? 'aco-parent' : scenario.parent
  const parentBody = scenario.parent_body ?? 'now = "x"\nnext = "Dispatch #9."'
  return {
    FAKE_LAND_OUTPUT: scenario.land_output ?? `freed: #7 and #8\nnext: #7\nmerged: ${MERGE_SHA}`, FAKE_LAND_CODE: scenario.land_code ?? 0, FAKE_LAND_SLEEP: scenario.land_sleep ?? '',
    FAKE_PARENT: parent ?? '', FAKE_PARENT_JSON: JSON.stringify(parent), FAKE_ITEM_STATE: scenario.item_state ?? 'closed', FAKE_PARENT_SHOW: JSON.stringify({ ok: true, reason: 'shown', state: 'open', body: parentBody }),
    FAKE_PARENT_ERROR: scenario.parent_error ?? '', FAKE_NOW_ERROR: scenario.now_error ?? '', FAKE_ITEM_SHOW_ERROR: scenario.item_show_error ?? '', FAKE_MERGED_HEAD: scenario.merged_head ?? '', FAKE_MERGE_COMMIT: MERGE_SHA, FAKE_MERGED_HEAD_ERROR: scenario.merged_head_error ?? '',
  }
}
// The fake gh's answer to a read of the item body.
const itemEnvironment = (scenario) => ({ FAKE_ITEM_BODY: scenario.item_body ?? '', FAKE_ITEM_CODE: scenario.item_code ?? 0, FAKE_ITEM_ERROR: scenario.item_error ?? '' })
// The fake gh's and aco's answers to the open step: the item title, the open pull requests of the branch (open_pulls: their numbers), the number a created pull request gets and the refusals of each call.
export const OPENED_PULL = 2
const pullEnvironment = (scenario) => ({
  FAKE_ITEM_TITLE: scenario.item_title ?? 'The item title', FAKE_OPEN_PULLS: JSON.stringify((scenario.open_pulls ?? []).map(number => ({ number }))), FAKE_LIST_CODE: scenario.list_code ?? 0, FAKE_LIST_ERROR: scenario.list_error ?? '',
  FAKE_CREATE_CODE: scenario.create_code ?? 0, FAKE_CREATE_ERROR: scenario.create_error ?? '', FAKE_CREATED_PULL: scenario.created_pull ?? OPENED_PULL, FAKE_CREATE_SUFFIX: scenario.create_suffix ?? '', FAKE_CHECK_ERROR: scenario.check_error ?? '', FAKE_CHECK_OUTPUT: scenario.check_output ?? '',
  FAKE_PATCH_CODE: scenario.patch_code ?? 0, FAKE_PATCH_ERROR: scenario.patch_error ?? '',
})
// The fake quality's answer to the dry run of the merge door: refused (exit 1) without an error line unless the caller gives the exit code and error line.
export const doorEnvironment = ({ code = 1, error = '' } = {}) => ({ FAKE_DOOR_CODE: code, FAKE_DOOR_ERROR: error })
// What `aco brief --json` prints: the claim (a scenario's `claim: null` is a lane without a live one) and its touched surfaces, an empty list for a lane that touches none (a scenario's undefined `touched_surfaces` leaves the key off, as an older aco does).
const briefOutput = (scenario) => JSON.stringify({ claim: 'claim' in scenario ? scenario.claim : { role: 'builder' }, touched_surfaces: 'touched_surfaces' in scenario ? scenario.touched_surfaces : [] })
// The lines a fake command appended to its log, or none.
export const loggedLines = (fakeBin, name) => fakeBin && fs.existsSync(path.join(fakeBin, name)) ? fs.readFileSync(path.join(fakeBin, name), 'utf8').trim().split('\n') : []
// How many times each fake program was called.
const callsOf = (fakeBin) => Object.fromEntries(['aco', 'gh'].map(program => [program, fakeBin && fs.existsSync(path.join(fakeBin, `${program}.calls`)) ? Number(fs.readFileSync(path.join(fakeBin, `${program}.calls`), 'utf8')) : 0]))
// The printer line a scenario's typedCommand rewrites; a reread keeps the line unless the scenario types it always.
const typedLine = (scenario, reread, line) => scenario.typedCommand && (!reread || scenario.typedAlways) ? scenario.typedCommand(line) : line

// The keys of a run that a resume replaces as a whole (lane.md, Awaiting-head results).
const RUN_FORM_KEYS = ['build', 'pr', 'tip', 'deltaFrom', 'answers', 'fixFirst', 'foldIn', 'land']

// The lane's own start refuses an input no run can start from before its first agent, so a start that reaches an agent has passed every input check.
async function startsFrom(source, args) {
  let reachedAgent
  const reached = new Promise(resolve => { reachedAgent = resolve })
  const stalled = () => { reachedAgent('started'); return new Promise(() => {}) }
  const run = compileLane(source)(args, stalled, async () => [], async () => [], () => {}, () => {})
  return Promise.race([reached, run])
}

// Every awaiting-head result names how the lane goes on: a resume that replaces the run's own run-form arguments and passes the lane's input checks, or a noResume sentence.
// A resume with neither a build nor a tip belongs to a blocked fixer's continue line, which names the branch's current head as tip.
async function assertNamesHowToGoOn(source, args, result, branchHead) {
  if (result?.status !== 'awaiting-head') return
  const named = ['resume', 'noResume'].filter(key => result[key] !== undefined)
  assert.equal(named.length, 1, `an awaiting-head result at ${result.stage} holds exactly one of resume and noResume, not [${named}]: ${result.reason}`)
  if (named[0] === 'noResume') return assert.match(result.noResume, /\S/)
  const { resume } = result
  assert.deepEqual(Object.keys(resume).filter(key => !RUN_FORM_KEYS.includes(key)), [], 'resume holds only the run-form keys')
  const blockedFixer = !resume.build && !resume.tip
  if (blockedFixer) assert.ok(result.requiredHeadActions.some(action => /current head as tip/.test(action)), 'a resume without a tip names the current head as tip in the actions')
  const kept = Object.fromEntries(Object.entries(args).filter(([key]) => !RUN_FORM_KEYS.includes(key)))
  const started = await startsFrom(source, { ...kept, ...resume, ...(blockedFixer && { tip: branchHead }) })
  assert.equal(started, 'started', `the resume of the awaiting-head result at ${result.stage} is refused at input: ${started?.reason}`)
}

// A fresh context holds only the ECMAScript built-ins, so a script naming a Node or web global fails with a ReferenceError as in the Workflow runtime.
// A run whose source has the bundle's exact length is named after its file, and the wrapper opening takes the place of the bundle's header comment line,
// so every character keeps its offset and line and the coverage run attributes branches to the true lines of the bundle;
// node merges coverage per file URL by character offset, so a run of another length stays unnamed.
export const keepsBundleLength = (body) => body.length === laneSource().length
const WRAPPER_OPENING = '(async function (args, agent, parallel, pipeline, phase, log) {'
const wrapped = (body) => {
  const headerEnd = body.indexOf('\n')
  if (!body.startsWith('//') || headerEnd < WRAPPER_OPENING.length) throw new Error('the bundle has no line-1 // header comment long enough to hold the wrapper opening')
  return `${WRAPPER_OPENING.padEnd(headerEnd)}${body.slice(headerEnd)}\n})`
}
const compileLane = (body) => new vm.Script(wrapped(body), keepsBundleLength(body) ? { filename: fileURLToPath(LANE_BUNDLE) } : {}).runInContext(vm.createContext({}))

// The changed files as the pull request's files listing pages them, 100 to a page.
const changedFilePages = (files = []) => Array.from({ length: Math.ceil(files.length / 100) }, (_, page) => files.slice(page * 100, page * 100 + 100).map(filename => ({ filename })))

// A tester answer that leaves testedTip out names the tip its brief gave it, as a tester that measured its tree does; an explicit value, an empty one included, stays. A function answer may resolve later.
const namingItsTip = (label, prompt, answer) => {
  const named = (given) => given && typeof given === 'object' && !('testedTip' in given) ? { ...given, testedTip: /lane tip ([0-9a-f]{7,40})/.exec(prompt)?.[1] } : given
  return label.startsWith('e2e-') ? Promise.resolve(answer).then(named) : answer
}

// What the fake `gh run view --log` prints: the log of a red job on the base tip, none without a scenario log.
const baseLogEnv = (text) => {
  if (text === undefined) return {}
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lane-base-log-')), 'log')
  fs.writeFileSync(file, text)
  return { FAKE_RUN_VIEW_CODE: 0, FAKE_RUN_LOG: file }
}

// The gh side of a ci-read answer: pr_head, view_code/view_error, checks (the listing), checks_code/checks_error, required
// (the contexts of the rules), rules_code/rules_error, base_runs (the base tip's check runs, one page each) and base_log (the text a red base job's log prints).
const ghEnv = (scenario, tip) => ({
  FAKE_PR_HEAD: scenario.pr_head ?? tip, FAKE_VIEW_CODE: scenario.view_code ?? 0, FAKE_VIEW_ERROR: scenario.view_error ?? '',
  FAKE_CHECKS: JSON.stringify(scenario.checks ?? []), FAKE_CHECKS_CODE: scenario.checks_code ?? 0, FAKE_CHECKS_ERROR: scenario.checks_error ?? '',
  FAKE_RULES: JSON.stringify([{ type: 'deletion' }, { type: 'required_status_checks', parameters: { required_status_checks: (scenario.required ?? []).map(context => ({ context })) } }]),
  FAKE_RULES_CODE: scenario.rules_code ?? 0, FAKE_RULES_ERROR: scenario.rules_error ?? '',
  FAKE_FILES: JSON.stringify(changedFilePages(scenario.changed_files)),
  FAKE_CHANGED_CODE: scenario.changed_code ?? 0, FAKE_CHANGED_ERROR: scenario.changed_error ?? '',
  FAKE_RUNLIST: JSON.stringify(scenario.head_runs ?? []), FAKE_RUNLIST_CODE: scenario.runlist_code ?? 0, FAKE_RUNLIST_ERROR: scenario.runlist_error ?? '',
  FAKE_BASE_RUNS: JSON.stringify((scenario.base_runs ?? []).map(run => ({ check_runs: [run] }))),
  ...baseLogEnv(scenario.base_log),
})

const readIfPresent = (file) => file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''

// answers holds each agent's result by its label; an agent without one ends without a result. Without answers only
// the sync step answers (an up-to-date lane), so a run gets as far as starting its first review round.
// options.transform rewrites the bundle source, so a test can break one part of it (partReplaced) or change one constant, and options.printerTransform rewrites the printer's source the same way (withConstants returns both).
export async function runLane(args, answers = {}, options = {}) {
  const source = (options.transform ?? ((text) => text))(laneSource())
  const launchedAgents = []
  const launchedPrompts = []
  const agentCalls = {}
  const isFixer = (label) => label.startsWith('fix-')
  const REREAD = '-reread'
  const LIMIT_PROBE = 'limit-probe-'
  // A rate-limit wait agent answers with the scenario of the relay agent it waits for.
  const baseLabel = (label) => (label.endsWith(REREAD) ? label.slice(0, -REREAD.length) : label).replace(/-wait-\d+$/, '')
  const isRelayed = (label) => /^(branch|begin|add|recording-|untree-|sync|scope-|ci-read-|fix-|checkpoint-|patch-|open|land|aftermath)/.test(baseLabel(label))
  const defaultAnswerFor = (label) => label.startsWith(LIMIT_PROBE) ? 'ok' : isRelayed(label) && !isFixer(label) ? {} : null
  // The branch carries the newest tip a builder, fixer or sync returned. A scope, sync or fixer answer says what the fake
  // git and aco print (scope: push_error, remote_tip, brief_error, claim; sync and fixer: head, parents, head_code,
  // main_code; a fixer's answer also holds its own report, which is returned with the printed line) and how the agent mishandled the printed line (nonce, edit, printed, printerMode: the printer mode it ran instead); the line itself always comes from
  // running the real printer the prompt carries. Without answers a sync leaves an up-to-date lane as it is.
  let newestTip = args?.tip
  const writtenRecords = []
  // The seconds each rate-limit wait printed as slept (undefined when it printed none, the printer leaving off a default); the printer's own sleep is skipped, so no test waits on the wall clock.
  const rateLimitSleeps = []
  let fakeBin
  const fakeCommands = () => {
    if (!fakeBin) {
      fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-fake-'))
      Object.entries({ git: FAKE_GIT, aco: FAKE_ACO, gh: FAKE_GH, quality: FAKE_QUALITY }).forEach(([program, script]) => installFake(fakeBin, program, script))
    }
    return fakeBin
  }
  // The plugin list Claude Code keeps, with the installed plugin's lane.js holding the build mark of the script under test; a branch or checkout answer's installed_build sets another mark, and installed_build: null lists no installed plugin, and installed_build: 'none' lists one whose lane.js holds no build mark, and installed_build: 'outside' lists one installed beyond the plugin directory.
  const installedPluginEnvironment = (scenario) => {
    const configuration = path.join(fakeCommands(), 'config')
    const installed = path.join(...(scenario.installed_build === 'outside' ? [fakeCommands()] : [configuration, 'plugins', 'cache']), 'installed')
    fs.mkdirSync(path.join(configuration, 'plugins'), { recursive: true })
    fs.mkdirSync(path.join(installed, 'workflows'), { recursive: true })
    const mark = 'installed_build' in scenario ? scenario.installed_build : /^const LANE_BUILD = '([0-9a-f]+)'$/m.exec(source)[1]
    fs.writeFileSync(path.join(installed, 'workflows/lane.js'), ['none', 'outside'].includes(mark) ? 'const NOTHING = 1\n' : `const LANE_BUILD = '${mark}'\n`)
    fs.writeFileSync(path.join(configuration, 'plugins/installed_plugins.json'), JSON.stringify({ plugins: mark === null ? {} : { 'atelier@atelier': [{ installPath: installed }] } }))
    return { CLAUDE_CONFIG_DIR: configuration }
  }
  // A ci-read answer defaults to the world the same round's watcher answer describes with its head, checks, requiredChecks and baseChecks, which the lane must not read from the watcher.
  const ciWorldOf = (label) => {
    const watcher = answers[label.replace('ci-read-', 'ci-')]
    return watcher && typeof watcher === 'object' ? { pr_head: watcher.head, checks: watcher.checks, required: watcher.requiredChecks, base_runs: watcher.baseChecks, base_log: watcher.base_log, changed_files: watcher.changedFiles } : {}
  }
  // The command of a courier relay (the add's, the pull request body's) as the agent runs it: its brief is cut out of a transcript of the courier (in a home it shares with its reread, as the runtime keeps both transcripts) into the scratch directory (a temporary one in place of the lane's), and a lane record it wrote is kept for the test.
  const recordHomes = {}
  const courierPrinted = (prompt, line, env, scenario, label) => {
    const directory = fs.mkdtempSync(path.join(fakeCommands(), 'record-'))
    const home = (recordHomes[baseLabel(label)] ??= path.join(directory, 'home'))
    writeCourierTranscript(home, prompt, label.endsWith(REREAD) ? 'courier-reread' : 'courier')
    const scratch = path.join(directory, 'scratch')
    const moved = inTestScratch(line, args.scratch, scratch, baseLabel(label) === 'add')
    const command = relayCommandOf(typedLine(scenario, label.endsWith(REREAD), moved), options.printerTransform)
    const printed = runCommandLine(scenario.record_command ? scenario.record_command(command) : command, { cwd: os.tmpdir(), shell: 'bash', env: { ...env, HOME: home } })
    const file = path.join(scratch, 'lane-record.json')
    if (fs.existsSync(file)) writtenRecords.push(fs.readFileSync(file, 'utf8'))
    return printed
  }
  // The runs the lane run has stored so far, as aco lists them: each add of the log with the record it stored. Without a stored_runs answer, a begin's read of the claim lists them before its own run.
  const storedBefore = () => {
    const log = path.join(fakeBin, 'aco.lane-record')
    const adds = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(line => line.startsWith('lane-record add ')) : []
    return adds.map((line, index) => {
      const words = line.split(' ')
      const valueOf = (option) => words[words.indexOf(option) + 1]
      return { run: valueOf('--run'), start_tip: null, follows: true, end_tip: valueOf('--end-tip'), ran: words.slice(words.indexOf('--ran') + 1), record: JSON.parse(writtenRecords[index] ?? writtenRecords.at(-1)) }
    })
  }
  const printerEnvironment = (scenario, line) => ({
    ...process.env, LC_ALL: 'de_DE.UTF-8', PATH: `${fakeCommands()}:${process.env.PATH}`, ...gitEnvironment(scenario, newestTip, args.branch), ...checkoutEnvironment(scenario), ...transportEnvironment(scenario), ...rateLimitEnvironment(scenario), ...itemEnvironment(scenario), ...recordEnvironment(scenario), ...installedPluginEnvironment(scenario), ...landEnvironment(scenario),
    FAKE_SHOW_OUTPUT: showOutput(scenario, line, storedBefore), ...pullEnvironment(scenario), ...doorEnvironment(), FAKE_BRIEF_OUTPUT: briefOutput(scenario), ...ghEnv(scenario, newestTip),
  })
  const printedBy = (prompt, scenario, reread, label) => {
    if ('printed' in scenario) return scenario.printed
    const line = prompt.split('\n').at(-1)
    const env = printerEnvironment(scenario, line)
    if (line.includes(" 'cut' ")) return editedBy(scenario, courierPrinted(prompt, line, env, scenario, label))
    const typed = typedLine(scenario, reread, line)
    const asked = scenario.printerMode ? resigned(typed.replace(/ 'scope' .* ('[^']*') [0-9a-f]{8}$/, ` '${scenario.printerMode}' $1 0`)) : typed
    const printed = runCommandLine(relayCommandOf(scenario.nonce ? resigned(asked.replace(/'[^']*' [0-9a-f]{8}$/, `'${scenario.nonce}' 0`)) : asked, options.printerTransform), { cwd: os.tmpdir(), env })
    return editedBy(scenario, printed)
  }
  // A -reread agent is the printer-only second read of a relay line: it answers its own label, else repeats its relay agent's scenario, and returns the printed line only.
  const answerFor = (label, prompt) => {
    const base = baseLabel(label)
    const reread = label.endsWith(REREAD)
    const given = label in answers ? answers[label] : base in answers ? answers[base] : defaultAnswerFor(base)
    if (typeof given === 'function') return reread ? { printed: given(prompt).printed } : namingItsTip(base, prompt, given(prompt))
    const answer = namingItsTip(base, prompt, isRelayed(label) && given ? { ...(base.startsWith('ci-read-') ? ciWorldOf(base) : {}), ...given } : structuredClone(given))
    if (answer?.tip && label === 'build') newestTip = answer.tip
    if (!isRelayed(label) || !answer) return answer
    const printed = printedBy(prompt, answer, reread, label)
    if (/-wait-\d+$/.test(label)) rateLimitSleeps.push(JSON.parse(printed).v.slept)
    if (answer.head && !base.startsWith('scope-')) newestTip = answer.head
    const { installed_build: _installedBuild, item_title: _itemTitle, item_body: _itemBody, item_code: _itemCode, item_error: _itemError, open_pulls: _openPulls, list_code: _listCode, list_error: _listError, create_code: _createCode, create_error: _createError, created_pull: _createdPull, create_suffix: _createSuffix, patch_code: _patchCode, patch_error: _patchError, check_error: _checkError, check_output: _checkOutput, pr_head: _prHead, checks: _checks, required: _required, base_runs: _baseRuns, changed_files: _changedFiles, changed_code: _changedCode, changed_error: _changedError, head_runs: _headRuns, runlist_code: _runlistCode, runlist_error: _runlistError, head: _head, parents: _parents, head_code: _headCode, branch_code: _branchCode, toplevel: _toplevel, common_dir: _commonDir, main_code: _mainCode, touched_paths: _touchedPaths, touched_surfaces: _touchedSurfaces, nonce: _nonce, edit: _edit, typedCommand: _typedCommand, typedAlways: _typedAlways, printerMode: _printerMode, push_error: _pushError, network_error: _networkError, network_fails: _networkFails, remote_tip: _remoteTip, brief_error: _briefError, claim: _claim, rate_exhausted_calls: _rateExhaustedCalls, rate_open_rounds: _rateOpenRounds, rate_reset_in: _rateResetIn, rate_error: _rateError, rate_graphql_refused: _rateGraphqlRefused, rate_retry_after: _rateRetryAfter, printed: _printed, ...report } = answer
    return reread ? { printed } : { ...report, printed }
  }
  // The worktree check and the begin of the run come before every lane's work and the add after every lane that leaves one, so the launch lists hold only the agents between them; agentCalls keeps both.
  // options.killAt names the agent whose launch ends the run: the Workflow runtime stops there, so every later agent and the script itself never answer.
  let killed = false
  let endRun
  const runEnded = new Promise(resolve => { endRun = resolve })
  const agent = async (prompt, agentOptions = {}) => { if (killed || agentOptions.label === options.killAt) { killed = true; endRun(); return new Promise(() => {}) } if (![WORKTREE_CHECK, 'begin', 'begin-retry', 'begin-show', 'begin-resume-show', 'add'].includes(agentOptions.label) && !agentOptions.label.startsWith('recording-') && !agentOptions.label.startsWith('untree-') && !agentOptions.label.startsWith(LIMIT_PROBE)) { launchedAgents.push(agentOptions.label); launchedPrompts.push(prompt) } agentCalls[agentOptions.label] = { prompt, options: structuredClone(agentOptions) }; return answerFor(agentOptions.label, prompt) }
  // A thunk that throws resolves to null, as in the Workflow runtime.
  const parallel = async thunks => Promise.all(thunks.map(thunk => thunk().catch(() => null)))
  const ignore = () => {}
  try {
    const result = await Promise.race([compileLane(source)(args, agent, parallel, async () => [], ignore, ignore), runEnded]).then(async ended => { if (printerServerFailure) throw printerServerFailure; await assertNamesHowToGoOn(source, args, ended, newestTip); return ended })
    return { killed, result: structuredClone(result), createdPulls: loggedLines(fakeBin, 'gh.created'), checkedPulls: loggedLines(fakeBin, 'aco.checked'), pullBody: fakeBin && fs.existsSync(path.join(fakeBin, 'gh.body')) ? fs.readFileSync(path.join(fakeBin, 'gh.body'), 'utf8') : null, patchedPulls: loggedLines(fakeBin, 'gh.patched'), patchedBody: fakeBin && fs.existsSync(path.join(fakeBin, 'gh.patched-body')) ? fs.readFileSync(path.join(fakeBin, 'gh.patched-body'), 'utf8') : null, laneRecordCalls: loggedLines(fakeBin, 'aco.lane-record').map(line => line.split(' ')), recordingCalls: loggedLines(fakeBin, 'aco.recording'), landCalls: loggedLines(fakeBin, 'aco.land'), nowAppended: loggedLines(fakeBin, 'aco.now'), pushed: Boolean(fakeBin) && fs.existsSync(path.join(fakeBin, 'git.pushed')), calls: callsOf(fakeBin), launchedAgents, launchedPrompts, agentCalls, writtenRecords, rateLimitSleeps, rateProbeRounds: Number(readIfPresent(fakeBin && path.join(fakeBin, 'gh.rate-calls'))) }
  } finally {
    if (fakeBin) fs.rmSync(fakeBin, { recursive: true })
  }
}

// The lane's record as aco computes it from the runs a lane run stored (aco's docs/specs/lane-record.spec.md, LANREC-77 to LANREC-83): the counts summed, the verdicts joined in order, each stage the choice of the last run that ran it, the sample taken if any run took it, else skipped if any skipped it, and a re-cut if any run states one.
// A record cut again after the last add belongs to no stored run.
export const storedLane = (run) => {
  const adds = run.laneRecordCalls.filter(call => call[1] === 'add')
  const stored = run.writtenRecords.slice(0, adds.length).map(text => JSON.parse(text))
  // aco refuses a record that holds a test verdict when the add's --ran leaves test out.
  stored.forEach((record, index) => assert.ok(!record.verdicts.some(verdict => verdict.stage === 'test') || adds[index].slice(adds[index].indexOf('--ran') + 1).includes('test'), `aco refuses the record of add ${index}: a test verdict needs test in --ran (${adds[index].join(' ')})`))
  const summed = (kind) => Object.fromEntries(['review', 'gate', 'ci', 'test'].map(stage => [stage, stored.reduce((total, record) => total + (record[kind]?.[stage] ?? 0), 0)]))
  const stageChoice = (stage) => stored.map(record => record.stages[stage]).filter(choice => choice !== 'none').at(-1) ?? 'none'
  const { version, risk, experiment } = stored.at(-1)
  const sampleStates = stored.map(record => record.sample)
  const sample = sampleStates.includes('taken') ? 'taken' : sampleStates.includes('skipped') ? 'skipped' : 'none'
  return { version, stages: Object.fromEntries(Object.keys(stored[0].stages).map(stage => [stage, stageChoice(stage)])), fix_rounds: summed('fix_rounds'), blocking: summed('blocking'), misses: summed('misses'), verdicts: stored.flatMap(record => record.verdicts), risk, sample, recut: stored.some(record => record.recut), ...(experiment && { experiment }) }
}

const transportEnvironment = (scenario) => ({
  FAKE_LATER_BEGIN_ERROR: scenario.later_begin_error ?? '', FAKE_ADDS_BEFORE_REFUSAL: scenario.adds_before_refusal ?? 1, FAKE_ADDS_BEFORE_ADD_REFUSAL: scenario.adds_before_add_refusal ?? 0, FAKE_ADD_REFUSALS: scenario.add_refusals ?? 1000, FAKE_PUSH_ERROR: scenario.push_error ?? '', FAKE_NETWORK_ERROR: scenario.network_error ?? '', FAKE_NETWORK_STDOUT: scenario.network_stdout ?? '', FAKE_NETWORK_FAILS: scenario.network_fails ?? 1, FAKE_BRIEF_ERROR: scenario.brief_error ?? '',
})

const rateLimitEnvironment = (scenario) => ({
  FAKE_RATE_EXHAUSTED_CALLS: scenario.rate_exhausted_calls ?? 0, FAKE_RATE_OPEN_ROUNDS: scenario.rate_open_rounds ?? 0, FAKE_RATE_RESET_IN: scenario.rate_reset_in ?? 600, FAKE_RATE_ERROR: scenario.rate_error ?? '', FAKE_RATE_GRAPHQL_REFUSED: scenario.rate_graphql_refused ?? '', FAKE_RATE_RETRY_AFTER: scenario.rate_retry_after ?? '',
})

// The runs `aco lane-record show --json` lists for the claim: this run's own entry (the printer's run id replaces @RUN@) and the earlier runs with the review verdicts their stored records hold.
const showOutput = (scenario, line, storedBefore) => JSON.stringify({ runs: scenario.stored_runs ?? [...storedBefore(), storedOwnRun()] }).replaceAll('@RUN@', line.match(/'([0-9a-f]{32}(?:-\d+)?)'/)?.[1] ?? '@RUN@')
export const storedOwnRun = (follows = true) => ({ run: '@RUN@', start_tip: null, follows, end_tip: null, ran: null, record: null })
const storedVerdictsRun = (stage, ran) => (...verdicts) => ({ run: 'earlier-run', start_tip: null, follows: true, end_tip: 'f0'.repeat(20), ran, record: { version: 1, verdicts: verdicts.map(([verdict, sha]) => ({ stage, verdict, sha })) } })
export const storedEarlierRun = storedVerdictsRun('review', ['build', 'review'])
export const storedGateRun = storedVerdictsRun('gate', ['review', 'gate'])

// The pattern of the continue line every awaiting-head result with a resume names right before its abandon line.
export const goOnLine = /^to go on, start a new run whose build, pr, tip, deltaFrom, answers, fixFirst, foldIn and land are those in resume and no others, with every other argument as before/

export const WORKTREE_CHECK = 'branch'

export const resumedLane = { item: 1, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', pr: 1, tip: 'abcdef0' }

export const APPROVE = { verdict: 'APPROVE', blocking: [], followups: [] }

// The line aco prints for a stored recording: sha256: and the 64 hex digits of its bytes.
export const STORED_DIGEST = `sha256:${'ab'.repeat(32)}`
export const PASS = { verdict: 'PASS', blocking: [], followups: [], cells: [{ cell: 'drives the entry point', result: 'held', command: 'run it', exit: '0' }] }

export const greenCi = (head) => ({ head, green: true, failing: [], checks: [{ name: 'quality / verdict', bucket: 'pass' }], requiredChecks: ['quality / verdict'] })

export const finding = (where, text) => ({ where, text, rule: 'recorded rule', evidence: 'recorded evidence' })

export const followup = (where, text, owner, inPlace) => ({ where, text, owner, ...(inPlace !== undefined && { inPlace }) })

export const builtReuse = 'extended lane/review.js reviewerBrief'
export const builtBody = 'Ran the lane tests and the static checks; both pass.'
export const webauthTips = { built: '7ac1653ab10c05e6b41a393d47a586a2bacb9640', firstFix: 'd7e50a7509ea87793fed5bdbabcf7df3955bc893', secondFix: '307742391d346d4579400c733ef7adbdeea5ef79' }

export const webauthC1Finding = 'src/webauth/jwt_verification.py:65 (_URL_CONTROL_OR_SPACE) via is_https_url, reached through OidcClientConfig.__post_init__ (src/webauth/oidc.py:73-92)'

export const webauthReplay = {
  name: 'webauth#57',
  args: { item: 57, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', build: 'recorded', risk: 'material' },
  testGap: { raisedBy: 'r1-gate', fixedBy: 'fix-2', number: 3, where: 'tests/test_oidc.py:479', mutation: 'drop quote_plus from the client-ID part of the Basic authorization only' },
  nextReview: 'r2-review',
  // The fix-in-place follow-ups by the fix that carried them, and how many follow-ups the head still routes when the lane is ready.
  foldIns: {
    accepted: {
      folded: [['src/webauth/oidc.py:130-133 (TokenEndpointAnswer)', webauthTips.firstFix], ['README.md:433-434 (OpenID Connect login paragraph)', webauthTips.firstFix], ['src/webauth/jwt_verification.py:365-372 (is_https_url)', webauthTips.secondFix]],
      open: [],
    },
    stopped: {
      folded: [['src/webauth/oidc.py:130-133 (TokenEndpointAnswer)', webauthTips.firstFix], ['README.md:433-434 (OpenID Connect login paragraph)', webauthTips.firstFix]],
      open: ['src/webauth/jwt_verification.py:365-372 (is_https_url)'],
    },
  },
  followupsToRoute: 3,
  answers: {
    build: { tip: webauthTips.built, body: builtBody, reuse: builtReuse, blocked: false },
    open: { created_pull: 58 },
    'r0-review': {
      verdict: 'REVISE',
      blocking: [
        finding('src/webauth/oidc.py:340-356 (_is_same_secret, _callback_parameters) via OidcRelyingParty.complete_login', 'complete_login raises UnicodeEncodeError on a hostile callback'),
        finding('tests/test_oidc.py:70-72, 463-476 (token request test) and 230-291 (_CALLBACK_REFUSALS)', 'Two behaviours this diff implements have no test that pins them'),
      ],
      followups: [
        followup('src/webauth/oidc.py:130-133 (TokenEndpointAnswer)', 'Follow-up (fix in place): the default repr prints the whole token body', '#57', true),
        followup('README.md:433-434 (OpenID Connect login paragraph)', 'Follow-up (fix in place): the README leaves out that any azp must name the client', '#57', true),
        followup("CLAUDE.md 'Code patterns'", 'The guidance names only one of the two arrangement modules', 'distributor'),
        followup('AGENTS.md:35-38 / .importlinter', 'The import claims are not enforced', '#49'),
      ],
    },
    'r0-gate': { verdict: 'REVISE', blocking: [finding('src/webauth/oidc.py:315', 'OidcClientConfig accepts endpoint URLs containing control characters')], followups: [], codexExit: 0 },
    'fix-1': {
      head: webauthTips.firstFix, mergeResolvedLaneConflict: true, disputed: [], blocked: false,
      files: ['README.md', 'pyproject.toml', 'src/webauth/__init__.py', 'src/webauth/config.py', 'src/webauth/jwt_verification.py', 'src/webauth/liveness.py', 'src/webauth/oidc.py', 'tests/test_jwt_verification.py', 'tests/test_liveness.py', 'tests/test_oidc.py', 'tests/test_web_auth_config.py', 'uv.lock'],
      regression: [
        { finding: 1, test: 'tests/test_oidc.py [lone-surrogate-not-percent-encoded]', before: 'failed', after: 'passed' },
        { finding: 2, test: 'tests/test_oidc.py [secret-form-encoded-before-basic-encoding]', before: 'failed', after: 'passed' },
        { finding: 3, test: 'tests/test_oidc.py [redirect-uri-with-a-carriage-return-in-its-path]', before: 'failed', after: 'passed' },
      ],
    },
    'r1-review': {
      verdict: 'REVISE',
      blocking: [finding(webauthC1Finding, 'C1 control characters are still accepted and stored')],
      followups: [
        followup('src/webauth/jwt_verification.py:365-372 (is_https_url)', 'follow-up (fix in place). A non-str argument now raises a bare TypeError', '#57', true),
        followup('overnightworks/webauth#57 body, claim-scope line for src/webauth/jwt_verification.py', 'The body says this lane only renames the function', '#57'),
      ],
    },
    'r1-gate': {
      verdict: 'REVISE', codexExit: 0, followups: [],
      blocking: [
        finding('src/webauth/jwt_verification.py:65', 'Endpoint validation still accepts C1 controls U+0080–U+009F'),
        finding('tests/test_oidc.py:479', 'The Basic-auth regression test does not pin the form-encoding of client_id'),
      ],
    },
    'fix-2': {
      head: webauthTips.secondFix, mergeResolvedLaneConflict: false, disputed: [], blocked: false,
      files: ['src/webauth/jwt_verification.py', 'src/webauth/oidc.py', 'tests/test_jwt_verification.py', 'tests/test_oidc.py'],
      regression: [
        { finding: 1, test: 'tests/test_oidc.py [redirect-uri-with-a-c1-control-character]', before: 'failed', after: 'passed' },
        { finding: 2, test: 'tests/test_oidc.py [redirect-uri-with-a-c1-control-character]', before: 'failed', after: 'passed' },
        { finding: 3, test: 'tests/test_oidc.py [client-id-form-encoded-before-basic-encoding]', before: 'passed', after: 'passed' },
        { finding: 4, test: 'tests/test_jwt_verification.py [key-set-url-not-a-string]', before: 'failed', after: 'passed' },
      ],
    },
    'r2-review': APPROVE,
    'r2-gate': { ...APPROVE, codexExit: 0 },
    'e2e-0': PASS,
    'ci-0': greenCi(webauthTips.secondFix),
  },
}

export const agentProvidersTips = { built: 'adfb04bc5b1f543f6060709047570d92550f905d', fix: '7c543ba55440b4d743eecf18aa9a1520aadeda55' }

export const agentProvidersReplay = {
  name: 'agent-providers#25',
  args: { item: 25, worktree: '/w', branch: 'b', contract: 'c', e2e: 'e', scratch: '/s', build: 'recorded', risk: 'material' },
  testGap: { raisedBy: 'r0-gate', fixedBy: 'fix-1', number: 1, where: 'tests/test_sse_codec.py:58', mutation: 'encode_event writes the event line before the id line' },
  nextReview: 'r1-gate',
  foldIns: {
    accepted: {
      folded: [['packages/agent-client/src/agent_client/wire.py:92 and :100 (ToolCall.tool_use_id, ToolResult.tool_use_id)', agentProvidersTips.fix], ['docs/decisions/0001-agent-service.md:238-246 (ruling f)', agentProvidersTips.fix]],
      open: [],
    },
    stopped: {
      folded: [],
      open: ['packages/agent-client/src/agent_client/wire.py:92 and :100 (ToolCall.tool_use_id, ToolResult.tool_use_id)', 'docs/decisions/0001-agent-service.md:238-246 (ruling f)'],
    },
  },
  followupsToRoute: 4,
  answers: {
    build: { tip: agentProvidersTips.built, body: builtBody, reuse: builtReuse, blocked: false },
    open: { created_pull: 26 },
    'r0-review': {
      verdict: 'APPROVE', blocking: [],
      followups: [
        followup('packages/agent-client/src/agent_client/wire.py:92 and :100 (ToolCall.tool_use_id, ToolResult.tool_use_id)', 'follow-up (fix in place). The valid tool_use_id rule is declared twice', 'follow-up (fix in place)', true),
        followup('docs/decisions/0001-agent-service.md:238-246 (ruling f)', 'follow-up (fix in place). Ruling (f) names only "any other field" as malformed_frame', 'follow-up (fix in place)', true),
        followup('packages/agent-client/src/agent_client/run_stream.py:96-104 (_violation_from)', 'Pre-existing. Violation details copy unbounded text', 'distributor'),
        followup('packages/agent-client/src/agent_client/sse.py:45 (encode_event)', 'Pre-existing model laxity the encoder makes visible', '#18'),
        followup('packages/agent-client/src/agent_client/run_stream.py:144-162 and :209-224', 'Ownership note (pre-existing): one rule lives in two places', 'distributor'),
        followup('tests/test_sse_codec.py:35-60 vs tests/test_wire_protocol.py:67-297', 'The test helpers are copied rather than shared', 'distributor'),
      ],
    },
    'r0-gate': { verdict: 'REVISE', blocking: [finding('tests/test_sse_codec.py:58', 'Add a literal expected-bytes assertion for a representative non-ASCII event')], followups: [], codexExit: 0 },
    'fix-1': {
      head: agentProvidersTips.fix, mergeResolvedLaneConflict: false, disputed: [], blocked: false,
      files: ['docs/decisions/0001-agent-service.md', 'packages/agent-client/src/agent_client/wire.py', 'tests/test_sse_codec.py'],
      regression: [{ finding: 1, test: 'tests/test_sse_codec.py::test_an_event_travels_as_one_frame_of_compact_utf8_json', before: 'passed', after: 'passed' }],
    },
    'r1-gate': { ...APPROVE, codexExit: 0 },
    'e2e-0': PASS,
    'ci-0': greenCi(agentProvidersTips.fix),
  },
}

export const replays = [webauthReplay, agentProvidersReplay]

// One past every blocking list a replay hands a fixer.
export const outOfRange = 9

export function answersWith(replay, { kind, mutation, testDraft = false, after = 'passed', proof = 'exact', proofNumber, strayProof = false, before, emptyTest = false }) {
  const answers = structuredClone(replay.answers)
  const { raisedBy, fixedBy, number, where } = replay.testGap
  const testGap = answers[raisedBy].blocking.find(f => f.where === where)
  if (kind) testGap.kind = kind
  if (testDraft) testGap.testDraft = '/s/draft_test.py'
  const regression = answers[fixedBy].regression
  const testGapProof = regression.find(recorded => recorded.finding === number)
  if (mutation) testGapProof.mutation = replay.testGap.mutation
  testGapProof.after = after
  if (emptyTest) testGapProof.test = ''
  if (before !== undefined) testGapProof.before = before
  if (proofNumber !== undefined) testGapProof.finding = proofNumber
  if (proof === 'omitted') regression.splice(regression.indexOf(testGapProof), 1)
  if (strayProof) regression.push({ finding: outOfRange, test: 'fold-in test', before: 'passed', after: 'failed' })
  return answers
}

// Sets the named number constants of the lane: a value of the shared block (RELAY_SHARED in the bundle, the relay-shared JSON of the printer) in both, a printer constant in the printer copy and any other constant in the bundle.
// The bundle edit pads a shorter value with trailing spaces so the run keeps the bundle's length; a name that neither declares throws, so a rename never leaves a test waiting for real.
const sharedDeclaration = (name) => new RegExp(`("${name}":\\s*)(\\d+)`)
const printerDeclaration = (name) => new RegExp(`^(${name} = )(\\d+)$`, 'm')
const bundleDeclaration = (name) => new RegExp(`^(\\s*const ${name} = )(\\d+)$`, 'm')
const edited = (text, declaration, value, padded) => text.replace(declaration, (_, head, digits) => `${head}${padded ? String(value).padEnd(digits.length) : value}`)
export const withConstants = (constants) => ({
  transform: (source) => Object.entries(constants).reduce((text, [name, value]) => {
    const declaration = [sharedDeclaration(name), bundleDeclaration(name)].find(candidate => candidate.test(text))
    if (declaration) return edited(text, declaration, value, true)
    if (!printerDeclaration(name).test(fs.readFileSync(PRINTER_FILE, 'utf8'))) throw new Error(`neither the bundle nor the printer declares the number constant ${name}`)
    return text
  }, source),
  printerTransform: (printer) => Object.entries(constants).reduce((text, [name, value]) => {
    const declaration = [sharedDeclaration(name), printerDeclaration(name)].find(candidate => candidate.test(text))
    return declaration ? edited(text, declaration, value, false) : text
  }, printer),
})
// Renames the brief's marker words where they are declared as quoted strings, in the bundle and in the printer, so a side that spells a marker itself no longer meets the other; the new word is as long, so the bundle keeps its length.
const renameMarkers = (text) => text.replace(/("BRIEF_(?:START|END)":\s*")BRIEF-/g, '$1MARKS-')
export const renamedBriefMarkers = { transform: renameMarkers, printerTransform: renameMarkers }
// Zeroes the wait before a retry of an unreachable forge and lets one call of the rate-limit wait step, whose sleep the copy skips, report it has slept all the way to its target.
export const NO_WAIT = { NETWORK_WAIT_SECONDS: 0, RATE_LIMIT_SLEEP_SECONDS: 999 }
export const noWait = withConstants(NO_WAIT)
// The launcher finds its transcript under the home directory, so the home the printer screens against is set in its source.
export const homeProbe = '/home/lane-home-probe'
export const withHome = { ...noWait, printerTransform: printer => noWait.printerTransform(printer).replace('os.path.expanduser("~")', `"${homeProbe}"`) }
// Screens against the worktree the lane is given, which the printer otherwise takes as the current directory.
export const withWorktree = { ...noWait, printerTransform: printer => noWait.printerTransform(printer).replace("Commands('.', worktree)", 'Commands(worktree, worktree)') }

// Returns once the condition holds and fails naming the condition when it does not within the seconds; the condition is a named function, so its name says what the test waited for.
export const waitFor = async (condition, seconds) => {
  const POLL_MILLISECONDS = 50
  for (let waitedMilliseconds = 0; !condition(); waitedMilliseconds += POLL_MILLISECONDS) {
    assert.ok(waitedMilliseconds < seconds * 1000, `no ${condition.name} within ${seconds} seconds`)
    await new Promise(resolve => setTimeout(resolve, POLL_MILLISECONDS))
  }
}

// Every part a test can import: main.js is the run itself and meta.js the script's header. A part that reads the run's arguments reads them from the runtime's global, which holds none here.
const LANE_PARTS = new URL('../plugins/atelier/lane/', import.meta.url)
const laneParts = () => {
  globalThis.args = undefined
  return Promise.all(fs.readdirSync(LANE_PARTS).filter(name => name.endsWith('.js') && !['main.js', 'meta.js'].includes(name)).map(name => import(new URL(name, LANE_PARTS))))
}

// Asserts that a prompt holds, whole, each sentence the named constants of the parts write.
export const briefStates = async (prompt, ...names) => {
  const parts = await laneParts()
  for (const name of names) {
    const declaring = parts.filter(part => name in part)
    assert.equal(declaring.length, 1, `one part exports ${name}`)
    assert.ok(prompt.includes(declaring[0][name]), `the brief states ${name}`)
  }
}

export const resumeTip = 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0'

export const olderTip = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2'

export const resumeFixedTip = 'd1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1d1'

export const tidy = followup('x.py:1', 'tidy the import order', 'distributor')

export const defectWithoutDraft = { ...finding('t.py:1', 'the code breaks the rule'), kind: 'defect' }

export const proofOf = (finding, overrides) => ({ finding, test: 't.py [case]', before: 'passed', after: 'passed', ...overrides })

export const docsFinding = { ...finding('README.md:1', 'a wrong word'), kind: 'docs' }

export const resumeFix = { head: resumeFixedTip, mergeResolvedLaneConflict: false, files: ['tests/x.py'], disputed: [], blocked: false }

export const resumeArgs = { ...resumedLane, tip: resumeTip }

export const unchangedFix = { ...resumeFix, head: resumeTip, files: [], regression: [] }

export const satisfied = (item, evidence = 'tests/x_test.py already pins it', finding, foldIn = 1) => ({ where: item.where, text: item.text, evidence, ...(finding ? { finding } : { foldIn }) })

export const reachesTheEnd = { 'r1-review': APPROVE, 'e2e-0': PASS, 'ci-0': greenCi(resumeTip) }

export const testGap = { ...finding('t.py:1', 'a behaviour has no test'), kind: 'test-gap' }

export const secondFix = { ...resumeFix, head: 'e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3', parents: [resumeFixedTip], files: ['tests/x.py'], regression: [] }

export const built = { tip: resumeTip, body: builtBody, reuse: builtReuse, blocked: false }

export const mainMovedTip = 'f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3f3'

export const mergedOnlyTip = 'e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2'

export const conflictsWithMain = { where: 'mergeable', kind: 'defect', text: 'the pull request conflicts with main', rule: 'r', evidence: 'CONFLICTING' }

export const mergeOnlyFix = { ...resumeFix, head: mergedOnlyTip, parents: [resumeTip, mainMovedTip], files: [], regression: [] }

// The contract's 'Head or helper' blockquote owns the delegated line; lane.js keeps a copy no script can read from it.
export const delegatedLineOfContract = () => {
  const contract = fs.readFileSync(new URL('../docs/contract/CONTRACT.md', import.meta.url), 'utf8')
  const section = contract.split('\n## ').find((part) => part.startsWith('Head or helper'))
  const quoted = section.split('\n').filter((row) => row.startsWith('>')).map((row) => row.slice(1).trim())
  return quoted.join(' ')
}

export const roundTip = (round) => String(round).repeat(40)
export const roundRed = (round, extra = () => {}) => () => { extra(); return { head: roundTip(round), green: false, failing: [{ ...defectWithoutDraft, where: `t.py:${round}` }] } }
export const roundFix = (round) => ({ ...resumeFix, head: roundTip(round), parents: [round === 1 ? resumeArgs.tip : roundTip(round - 1)] })
// A fix that changes a lane file outside production moves the tip to a commit a review judges, so the record's last verdict names it.
export const reviewedRoundFix = (round) => ({ ...resumeFix, head: roundTip(round), parents: [round === 1 ? resumeArgs.tip : roundTip(round - 1)], files: ['tests/x.py'], regression: [] })
export const roundReviews = Object.fromEntries([1, 2, 3, 4].map(round => [`r${round}-review`, APPROVE]))

// A tester whose answer the test releases: the lane starts it and goes on with the CI side until `resolve` gives its verdict.
export const heldTester = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve, answer: () => promise } }

// A red CI job and the base-run listing entries the shared-red tests build their watcher answers from.
export const redOnHead = (name) => ({ where: name, kind: 'defect', text: `${name} fails`, rule: `CI check ${name}`, evidence: 'boom' })
let runId = 0
export const run = (name, conclusion, completedAt = '2026-11-13T10:00:00Z') => ({ id: ++runId, name, status: conclusion ? 'completed' : 'in_progress', conclusion, completed_at: conclusion ? completedAt : null })
export const advisoryFinding = (rule = 'GHSA-ghv9-86vm-4v8m', where = 'pnpm-lock.yaml') => ({ where, kind: 'defect', text: 'cross-spawn 7.0.3 is affected', rule, evidence: `audit ${where} cross-spawn`, advisory: true })
export const redJob = (name, failingStep, ids = ['11', '22']) => ({ name, link: `https://github.com/o/n/actions/runs/${ids[0]}/job/${ids[1]}`, runId: ids[0], jobId: ids[1], failingStep, findings: [redOnHead(name)] })

// The CI tests' arrangement: a lane at the resume tip whose fix, review and tester answers reach the CI stage, and a CI answer for it.
export const tip = resumeTip
export const lane = resumeArgs
export const alreadySatisfied = { head: tip, mergeResolvedLaneConflict: false, files: [], regression: [], disputed: [], blocked: false, resolved: [{ foldIn: 1, where: tidy.where, text: tidy.text, evidence: 'already pinned' }] }
export const reachesCi = { 'fix-1': alreadySatisfied, 'r1-review': APPROVE, 'e2e-0': PASS }
export const required = 'quality / verdict'
export const check = (name, bucket) => ({ name, bucket })
export const ciAnswer = (checks, extra = {}) => ({ head: tip, green: true, failing: [], checks, requiredChecks: [required], ...extra })
// A red verdict: the job's link, its watcher finding and its coloured closing log line when only quality's door can merge.
export const verdictLink = 'https://github.com/o/n/actions/runs/11/job/22'
export const verdictFailing = [{ where: required, kind: 'defect', text: 'red', rule: 'CI check quality / verdict', evidence: 'red' }]
export const loosenLine = (text) => `verdict\tUNKNOWN STEP\t2026-11-08T04:00:00.0000000Z \u001b[31m${text}\u001b[0m`
export const declaredOnly = loosenLine('! red · only declared loosenings · only the door merges it · 3s')
export const driveCi = (ci, args = lane, read, more = {}) => runLane({ ...args, foldIn: [tidy] }, { ...reachesCi, 'ci-0': ci, ...(read && { 'ci-read-0': read }), ...more })

// The arguments of a lane that still has to build, and a test option that lets a long scripted run take a few seconds.
export const builtLane = { ...resumedLane, pr: undefined, tip: undefined, build: 'b' }
export const tolerates = { timeout: 5000 }
// A gate verdict that raises one blocking finding.
export const gateRaises = { verdict: 'REVISE', blocking: [defectWithoutDraft], followups: [] }

// Labels of the agents that judge a lane (review, tester, stand-in, gate) or fix it.
export const judgingAgent = (label) => /^(r\d|e2e|standin|gate|fix)/.test(label)

// A lane whose review reads the item body and the pull request through gh.
export const bodyLane = { ...resumedLane, item: 7, pr: 9, repo: 'o/r' }

// What a Codex run that hit its usage limit answers.
export const limitLine = 'You’ve hit your usage limit. Upgrade to Pro or try again at Nov 4th, 2026 7:57 AM.'
// What a Codex courier answers when its run failed: the verdict failed, with the exit status of Codex (-1 when the courier ended it) and the note it gives.
export const failedCourier = ({ codexExit = 1, note } = {}) => ({ verdict: 'failed', blocking: [], followups: [], codexExit, ...(note !== undefined && { note }) })
// What a Codex courier answers when it was silent past its threshold and the courier killed it.
export const codexHung = failedCourier({ codexExit: -1, note: 'Codex run silent past the threshold and killed' })
// What a Codex courier answers when it exited cleanly with a verdict other than the one it printed.
export const contradictoryCourier = failedCourier({ codexExit: 0, note: 'Verdict was REVISE, not failed' })
export const limited = (line = limitLine, resetsAt = 'Nov 4th, 2026 7:57 AM', codexExit = 1) => ({ ...failedCourier({ codexExit, note: 'tail' }), limit: { line, resetsAt } })

export const materialLane = { ...resumeArgs, risk: 'material', productionPaths: ['src/'] }
// A lane whose item number is a multiple of the sample interval, so its final gate is sampled.
export const sampledLane = { ...resumeArgs, item: 10 }
export const failedAtReview = (result) => assert.deepEqual([result.status, result.stage], ['failed', 'review'])
export const reviewFinding = finding('a.py:1', 'review finding')
export const gateFinding = finding('b.py:2', 'gate finding')
export const reachesToCi = { 'fix-1': { ...unchangedFix, resolved: [satisfied(tidy)] }, ...reachesTheEnd }
// The e2e tester agents a run launched.
export const testerLabels = (launchedAgents) => launchedAgents.filter(label => /^e2e-\d+$/.test(label))
// The printer-only agents a run launched to read a relay line a second time.
export const rereadAgents = (result) => result.launchedAgents.filter(label => label.endsWith('-reread'))
