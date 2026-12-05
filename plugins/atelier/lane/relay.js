// The one finding the lane writes when a builder ends without a result (checkpointOrFail) and a fixer reading it may find already met.
const CHECKPOINT_FINDING_WHERE = 'the build brief'
// The gate check that collects many causes under one name; a pull request adds causes (undeclared loosenings, unmatched declarations) that its base tip's run never judges.
const VERDICT_CHECK = 'quality / verdict'
// The Sonar check beside the verdict: with both red and nothing else open, only quality's merge door can tell whether the pull request merges.
const SONAR_CHECK = 'quality / sonar'
// The word the history keeps for a CI read whose red the merge door's dry run accepted.
const DOOR_VERDICT = 'DOOR'
// A fixer's unchanged tip answers the checkpoint finding when it is the only finding and the fixer reports the brief met.
const checkpointMet = (fixed, blocking) => Boolean(fixed.briefMet) && blocking.length === 1 && blocking[0].where === CHECKPOINT_FINDING_WHERE
// Why the pull request did not open, or null once it exists and aco check accepted its lines; the printed values name the call that failed, and the number is the pull request that exists even when aco check refused it.
function openProblem(relayed) {
  if (!relayed || relayed.problem) return `the open step ${relayed ? relayed.problem : 'returned no result'}`
  if (relayed.unreachable) return relayed.unreachable
  const { list, item, create, check, number } = relayed.values
  if (list.code !== 0) return `listing the pull requests of the branch exited ${list.code}: ${list.err}`
  if (!Number.isInteger(number)) {
    if (item.code !== 0) return `reading the item title exited ${item.code}: ${item.err}`
    return create.code === 0 ? `gh pr create printed no pull request number: ${create.out}` : `gh pr create exited ${create.code}: ${create.err}`
  }
  return check.code === 0 ? null : `aco check ${number} refused the pull request's lines: exit ${check.code}: ${check.err}`
}
// The relay request of a step that only runs commands: the facts of the lane when it has any, then the sentence that keeps the relaying agent from editing files.
const commandRequest = ({ facts, ...request }) => {
  const factsLine = facts ? `${facts}\n` : ''
  return { ...request, brief: `${factsLine}Change nothing in the files;` }
}
// The exit code the printer reports for a call it cut off at its time limit.
export const RELAY_TIMEOUT_EXIT_CODE = 124
// Runs one relay step and, when GitHub's rate limit refused a call of a step that changes nothing the lane could not repeat, waits for the reset GitHub names and runs the step again, repeating until the RATE_LIMIT_WAIT_BOUND_SECONDS total wait or the 16 wait calls end it; the callers see only the final read.
export async function laneRelay(A) {
  const relayed = await relayStep(A)
  return A.answerKind ? relayed : relayAfterReset(A, relayed, 0, 0)
}

// Waits and runs the step again for as long as the rate limit refuses it; each round adds wait calls, so the MAX_RATE_LIMIT_WAIT_CALLS bound ends it.
async function relayAfterReset(A, relayed, spent, waitCalls) {
  if (!relayed?.values?.limited?.length) return relayed
  const waited = await waitForRateLimitReset(A, spent, waitCalls)
  if (waited.stop) return { ...relayed, unreachable: `${relayed.unreachable} ${waited.stop}` }
  return relayAfterReset(A, await relayStep(A), waited.spent, waited.waitCalls)
}

// The most one lane step sleeps in total for a reset, the reset it accepts beyond that (clock skew), and the calls of the wait step, (3600 + 60) / 240 + 1, that end a loop a stuck clock would otherwise keep going.
const RATE_LIMIT_WAIT_BOUND_SECONDS = 3600
const RATE_LIMIT_RESET_SKEW_SECONDS = 60
const RATE_LIMIT_SLEEP_SECONDS = 240
const MAX_RATE_LIMIT_WAIT_CALLS = 16
// The most paths the printer lists of one git answer; the lane's briefs name the cut.
const PRINTED_PATH_LIMIT = 50
// The characters of error text one relay line carries, shared by its failed commands, each keeping its front (aco's and GitHub's refusals put the reason first) and ending with the marker when cut.
// The sum of the longest error texts one line has to hold: GitHub's rate-limit answer to a run listing in the lane journals of 20 November to 3 December 2026 (533 characters, with the request id and the request URL) and the longest refusal aco printed there (212 characters; aco's own cap, REFUSAL_LINE_LENGTH_LIMIT in refusal_text.py, is 200 and a forge's foreign text can pass it).
const GITHUB_ERROR_LONGEST = 533
const ACO_REFUSAL_LONGEST = 212
const ERROR_LINE_BUDGET = GITHUB_ERROR_LONGEST + ACO_REFUSAL_LONGEST
const ERROR_CUT_MARKER = '...'
// The printer's statements that cut each failed command's error to its share of the budget.
const ERROR_CUT_PYTHON = `errored=[n for n,v in values.items() if isinstance(v,dict) and v.get("err")];room=${ERROR_LINE_BUDGET}//max(1,len(errored));marker=${JSON.stringify(ERROR_CUT_MARKER)};values.update({n:{**values[n],"err":values[n]["err"][:room-len(marker)]+marker} for n in errored if len(values[n]["err"])>room})`
// The error front the head is told of a line that failed its CRC twice: aco's own cap on a refusal line.
const HEAD_ERROR_FRONT = 200

// The first failed command that carries an error text in a relay line that cannot be trusted, read from the printed text itself: its exit and the front of its error.
function failureSeen(printed) {
  const seen = /"code":([1-9]\d*),"err":"((?:[^"\\]|\\.)+)/.exec(String(printed))
  if (!seen) return ''
  let text = seen[2]
  try { text = JSON.parse(`"${seen[2]}"`) } catch { /* the raw text stays when the escapes do not parse */ }
  return `; its first failed command exited ${seen[1]} with the error ${text.length > HEAD_ERROR_FRONT ? text.slice(0, HEAD_ERROR_FRONT - ERROR_CUT_MARKER.length) + ERROR_CUT_MARKER : text}`
}

// Runs the wait step, which reads `gh api rate_limit` (it costs no quota) and sleeps toward the named reset, until nothing is exhausted or the reset has passed; returns the seconds slept and the calls made, or why the lane stops waiting.
async function waitForRateLimitReset(A, spentBefore, callsBefore) {
  let spent = spentBefore
  let waitCalls = callsBefore
  const firstOfRound = callsBefore
  while (waitCalls < MAX_RATE_LIMIT_WAIT_CALLS) {
    const nonce = `${A.nonce}-wait-${waitCalls}`
    const waited = await relayStep({ delegatedLine: A.delegatedLine, worktree: A.worktree, agentOptions: A.agentOptions, reread: A.reread, ...commandRequest({ label: `${A.label}-wait-${waitCalls}`, phase: A.phase, step: 'wait', relayArgs: [nonce], nonce }) })
    waitCalls++
    if (!waited || waited.problem || waited.unreachable || waited.values.rate.code !== 0) return { stop: "Its rate limit could not be read with `gh api rate_limit`, so no reset is known." }
    const { exhausted, now, reset, slept } = waited.values
    spent += slept
    if (!exhausted.length) return waitCalls === firstOfRound + 1 ? { stop: '`gh api rate_limit` shows nothing exhausted any more, yet the call is still refused.' } : { spent, waitCalls }
    if (reset - now > RATE_LIMIT_WAIT_BOUND_SECONDS + RATE_LIMIT_RESET_SKEW_SECONDS) return { stop: `The reset ${exhausted.join(', ')} names is more than ${RATE_LIMIT_WAIT_BOUND_SECONDS} seconds away.` }
    if (now + slept >= reset) return { spent, waitCalls }
    if (spent > RATE_LIMIT_WAIT_BOUND_SECONDS) return { stop: `The refusal held after waiting ${spent} seconds for the reset.` }
  }
  return { stop: 'The refusal held after the most waits the lane makes for the reset.' }
}

// What a relay line leaves off: the value a key holds when it reports nothing (exit code 0 with no error text or output, an empty list, no finding paths, a stored-runs view with nothing stored). Copying agents tidy such values away,
// so the printer never prints them and the reader puts them back once the CRC passed. A value with no declared default (`lane.follows`, the scope step's `claimed`, the fix step's `diff` entries) is always printed.
function relayDefaults(step) {
  const exited = () => ({ code: 0, err: '' })
  const exitedWithOutput = () => ({ ...exited(), out: '' })
  const quiet = () => ({ code: 0 })
  const storedRuns = () => ({ ...exited(), approved: [], gateRan: false, lastGate: null, lost: false, ended: null })
  const listedChecks = () => ({ ...quiet(), open: [] })
  return {
    wait: { rate: exited(), exhausted: [], slept: 0 },
    open: { list: exited(), item: exited(), create: exitedWithOutput(), check: exited() },
    branch: { branch: exitedWithOutput(), top: exitedWithOutput(), common: exitedWithOutput(), run: exitedWithOutput(), item: exited() },
    scope: { before: exitedWithOutput(), descends: exited(), attach: exitedWithOutput(), current: exitedWithOutput(), push: exitedWithOutput(), remote: exitedWithOutput(), head: exitedWithOutput(), behind: exited(), parents: exitedWithOutput(), second_parent_in_main: exitedWithOutput(), brief: exited(), surfaces: 0 },
    record: { check: exited() },
    begin: { start: exitedWithOutput(), begin: exitedWithOutput(), lane: storedRuns() },
    show: { lane: storedRuns() },
    add: { end: exitedWithOutput(), add: exitedWithOutput() },
    recording: { add: exitedWithOutput() },
    sync: { head: exitedWithOutput(), parents: exitedWithOutput(), main: exitedWithOutput(), conflict: exited() },
    fix: { head: exitedWithOutput(), parents: exitedWithOutput(), main: exitedWithOutput(), remote: exitedWithOutput(), diffall: { ...exited(), size: 0 }, tree: exitedWithOutput(), mergetree: exitedWithOutput(), merged: exited() },
    ci: { view: quiet(), runs: quiet(), rules: quiet(), changed: quiet(), headruns: quiet(), checks: listedChecks(), shared: [], changed_index: [] },
  }[step]
}
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const sameValue = (a, b) => isPlainObject(a) && isPlainObject(b) ? Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => key in b && sameValue(a[key], b[key])) : JSON.stringify(a) === JSON.stringify(b)
// The values as the printer prints them: every entry equal to its declared default is left off, an entry that has defaults of its own key by key; a copier writes such entries back.
const withoutDefaults = (defaults, values) => Object.fromEntries(Object.entries(values)
  .filter(([key, value]) => !sameValue(defaults[key], value))
  .map(([key, value]) => [key, isPlainObject(value) && isPlainObject(defaults[key]) ? withoutDefaults(defaults[key], value) : value]))
// The values of a line whose CRC passed with the declared defaults under them; an entry that has defaults of its own is completed key by key.
const withDefaults = (defaults, printed) => ({ ...defaults, ...Object.fromEntries(Object.entries(printed).map(([key, value]) => [key, isPlainObject(value) && isPlainObject(defaults[key]) ? withDefaults(defaults[key], value) : value])) })

// What the fixer reports of a regression test on either side of its fix: it ran and passed, ran and failed, or was not run on this machine.
const TEST_STATES = { passed: 'passed', failed: 'failed', notRun: 'not run' }
const TEST_STATE = { type: 'string', enum: Object.values(TEST_STATES) }

// The fixer's entries that name a fold-in by its number (its position in the list, from 1).
const answerFor = (list, index) => (list || []).filter(a => a.foldIn === index + 1)

// Without the head's productionPaths every path counts as production but the repository's tests and its documentation (a file in a docs/ directory, or named README or CHANGELOG, with a documentation extension: .md, .rst, .txt or none), so a layout without src/ still re-opens the gate and a script under docs/ does too; prompts and skills in Markdown, spec files (*.spec.md) and the contract files under docs/contract/ are production.
const TEST_DIRECTORY = /(^|\/)tests?\//
const DOCUMENTATION_DIRECTORY = /(^|\/)docs\//
const TEST_NAMES = [/^test_/, /_test\./, /\.test\./]
const DOCUMENTATION_NAME = /^(README|CHANGELOG)(\.|$)/
const PRODUCTION_DOCUMENTATION = [/\.spec\.md$/, /(^|\/)docs\/contract\//]
const DOCUMENTATION_EXTENSION = /^([^.]+|.*\.(md|rst|txt))$/
const isTestOrDocumentation = (path) => {
  const name = path.split('/').pop()
  const documentation = !PRODUCTION_DOCUMENTATION.some(production => production.test(path)) && (DOCUMENTATION_DIRECTORY.test(path) || DOCUMENTATION_NAME.test(name)) && DOCUMENTATION_EXTENSION.test(name)
  return TEST_DIRECTORY.test(path) || TEST_NAMES.some(test => test.test(name)) || documentation
}
const isProduction = (path, productionPaths) => productionPaths ? productionPaths.some(prefix => path.startsWith(prefix)) : !isTestOrDocumentation(path)

// A test-gap's proof is its mutation and a passing test after the fix, so an unrun before beside a named mutation proves nothing less.
const provenByMutation = (proof, finding) => finding.kind === 'test-gap' && proof.after === TEST_STATES.passed && Boolean((proof.mutation || '').trim())

// The sync step's brief: merge main into the lane and hand every conflict that is no ledger or generated file back.
function syncBrief({ facts, branch, hasLedgers, hasGenerated, git }) {
  const either = hasLedgers || hasGenerated
  const andGeneratedFiles = hasGenerated ? ' and the generated files' : ''
  const runGenerators = hasGenerated ? `run each generated file's command, then \`${git} add\` its path yourself (the command need not stage it), ` : ''
  const resolveConflicts = either
    ? `Conflicts only in the append-only ledgers${andGeneratedFiles}: resolve them as the lane facts say, ${runGenerators}commit the merge, run \`${git} push origin '${branch}'\`. `
    : ''
  return (
    `${facts}\nBring the lane up to date with main and change nothing else. Run each command exactly as written, with its -C option. Run \`${git} fetch origin && ${git} merge-base --is-ancestor origin/main HEAD\`; when it exits 0, the lane already contains main: change nothing. ` +
    `Otherwise run \`${git} merge origin/main\`; when it merges cleanly, run \`${git} push origin '${branch}'\`. ` +
    resolveConflicts +
    (hasGenerated ? `Only when a command fails, or its path is still unmerged after \`${git} add\`, run \`${git} merge --abort\` and put the command and its output in note. ` : '') +
    (either ? `Any other conflict: ` : `Any conflict: `) +
    `run \`${git} merge --abort\`, confirm \`${git} status --porcelain\` is empty, push nothing, and put the conflicting paths in note. Last, whatever happened,`
  )
}

const fixerSubject = (pr, branch) => (pr ? `PR #${pr}` : `branch ${branch}`)
const acoCheckDuty = (pr) => (pr ? ` Run \`aco check ${pr}\` from the worktree.` : '')

// Builds the briefs of the sync and fix steps and owns the schemas of their reports, runs one printer command through an agent and returns the answer of the agent together with the CRC-checked values of the line it relays; for the fix step it judges the fixer's answer against the findings and fold-ins it answered, and for the ci step it reads those values and splits the failing checks into own and shared.
async function relayStep(A) {
  const { label, phase: phaseName, step, relayArgs, nonce, agentOptions, reread, before } = A

  // A value a command prints reaches a decision only through one line the PRINTER wrote: the agent runs it and relays the
  // line unchanged, and a retyped or edited line fails its CRC32. The printer holds no single quote, so the shell passes
  // it as one argument. Its first argument is the worktree it changes into, its second names the step whose commands it runs, its last is the CRC32 of the arguments before it, which it checks first; the branch step reports the branch the worktree has checked out, its resolved top directory (`top`) and the git directory it shares with the main checkout (`common`), and, when a word is passed, also reads the item body through api(repo) and relays only whether the body quotes the word, that read's exit code and error output, and mints the run id the begin and add steps pass to aco, the recording step runs `aco recording add` on the file it is given and reports its exit code, error output and printed line, the begin step runs `aco lane-record begin` and the add step `aco lane-record add`, each with the tip resolved by `git rev-parse` to 40 digits and each reporting its exit code and error output; after a begin that exited 0, the begin step runs `aco lane-record show --json` and reports only its exit code and error output, this run's own `follows`, the shas of the earlier runs' stored review verdicts `approve` (the stored runs other than this run's id), whether an earlier run ran the gate (`gateRan`), the verdict of the last stored gate verdict (`lastGate`) and whether a stored run is lost (`lost`: an earlier run without a record, or an earlier run that does not follow), the scope step reads the checked-out branch (`before`), re-attaches the branch with `git checkout -B <branch> HEAD` only when HEAD is detached at a descendant of the local branch, reads the branch again (`current`) and pushes only when it is the lane branch, reports whether HEAD is an ancestor of the remote branch (`behind`), and never forces a push,
  // relays HEAD's parents and whether its second parent is in origin/main, at most PRINTED_PATH_LIMIT paths and no text of aco brief but its exit code and error output, the record step reports the exit code and error output of `aco lane-record check` on the record file, the sync step reports the lane tip, its parents and whether it contains origin/main and, only when git's own merge of the lane tip and origin/main does not come out clean, that merge's exit code, its tree line and its conflicted paths (at most PRINTED_PATH_LIMIT, with their count), the fix step reports those sync values and, per finding path the lane sent, the size in characters of the diff of that path in the first-parent commits between the held tip and HEAD, a merge showing only its conflict resolution, and the same size for the whole range, never the diff text, and the tree of HEAD and the tree git itself produces by merging HEAD's first two parents (the first line of `git merge-tree --write-tree`), and the paths the first-parent merge commits since the held tip change against their remerge (at most PRINTED_PATH_LIMIT, with their count, left out when none), and the ci step reports the pull request head, the count of listed checks, the checks that are neither pass nor skipping, each required context of the base whose bucket is not pass, with its bucket or missing, the exit code of each gh call, left out when it is 0 and the call has nothing else to carry, and its error output where it is not empty, the positions, among the finding paths the lane sent, of those that the pull request changes (the lane passes the finding paths as the last argument but one, each percent-encoded and joined by commas, so the argument holds no quote or backslash a copier could break; the file listing is paginated and never relayed), the exit code and error output of the head's workflow run listing, and the checks red on head that failed on the base tip too; a failed read of the pull request (gh api pulls/<n>, which spends no GraphQL points) ends its reads. the open step lists the open pull requests of the branch, creates one with `gh pr create` (title read from the item, body from the file it is given) only when none exists, then runs `aco check` on the number and reports each call's exit code and error output and the number. A call that fails with a network marker or with GitHub's rate limit is retried (see NETWORK_WAIT_SECONDS) and, still failing, puts its name into unreachable, and into limited when the rate limit refused it. Only when the verdict check (the check named quality / verdict) is red, the ci step also reads that job log with gh run view and relays two values of it, never its text: whether a line closes the verdict red with `only declared loosenings`, and whether its closing line counts an undeclared loosening or an unmatched declaration (a cause only a pull request has); the lines come in any order and carry a job name, a step and a timestamp before their text. The door's dry run is the one place the printer names the door: when the open checks are the verdict (with that job link) and at most `quality / sonar`, all red, the ci step also runs `quality merge <owner>/<repo>#<pr> --head <head> --dry-run` (the base repository and head of the same pull read), never without --dry-run, and reports as door its exit code and the `error:` line of its error output, nothing of its output; the step stays out of the printed values when it did not run.
  // A git or gh call that fails with one of these untranslated network or rate-limit markers, or an aco brief call whose stdout JSON has the reason unreachable, is run again after this many seconds; the tests rewrite the constant to 0.
  const NETWORK_WAIT_SECONDS = 30
  // The printer waits at most twice, gives each call 60 s and stops retrying once its run nears 240 s, inside the 300 s Bash timeout RELAY_ASK asks for.
  const PRINTER = [
    'import json,os,re,shutil,subprocess,sys,time,urllib.parse,uuid,zlib',
    'worktree,step,*rest,nonce,crc=sys.argv[1:]',
    'crc=="%08x"%zlib.crc32(chr(0).join(sys.argv[1:-1]).encode()) or sys.exit("the arguments are not those the lane built");os.chdir(worktree)',
    'received=[urllib.parse.unquote(p) for p in rest[2].split(",") if p] if step=="ci" else []',
    'diffed=[urllib.parse.unquote(p) for p in rest[1].split(",") if p] if step=="fix" else []',
    `wait=${NETWORK_WAIT_SECONDS};path_limit=${PRINTED_PATH_LIMIT}`,
    `sleep_most=${RATE_LIMIT_SLEEP_SECONDS}`,
    `sleep_within=${RATE_LIMIT_WAIT_BOUND_SECONDS + RATE_LIMIT_RESET_SKEW_SECONDS}`,
    'start=time.monotonic();waits=[];unreachable=set()',
    'network=re.compile("Could not resolve host|Failed to connect to|check your internet connection or https://githubstatus.com")',
    'limit=re.compile("API rate limit already exceeded|API rate limit exceeded|secondary rate limit|rate limit is reached")',
    `timed_out=lambda c:subprocess.CompletedProcess(c,${RELAY_TIMEOUT_EXIT_CODE},"","timed out: "+c[0])`,
    String.raw`exec("def typed(s):\n try:return json.loads(s).get(\"reason\")==\"unreachable\"\n except Exception:return False\ndef down(c,p):return bool(limit.search(p.stderr)) or (typed(p.stdout) if c[:2]==(\"aco\",\"brief\") else bool(network.search(p.stderr)))\ndef call(c):\n while 1:\n  try:p=subprocess.run(c,capture_output=True,text=True,env={**os.environ,\"LC_ALL\":\"C\"},timeout=max(5,min(60,240-time.monotonic()+start)))\n  except subprocess.TimeoutExpired:p=timed_out(c);p.down=1;return p\n  if p.returncode==0 or not down(c,p):return p\n  if len(waits)>1 or time.monotonic()-start+wait>=240:p.down=1;return p\n  waits.append(1);time.sleep(wait)")`,
    String.raw`exec("def laneview(s,run):\n try:\n  runs=json.loads(s)[\"runs\"];own=[r for r in runs if r[\"run\"]==run][0];others=[r for r in runs if r[\"run\"]!=run];verdicts=[v for r in others for v in((r[\"record\"] or {}).get(\"verdicts\") or[])];gates=[v for v in verdicts if v[\"stage\"]==\"gate\"]\n  return dict(follows=own[\"follows\"],approved=list(dict.fromkeys(v[\"sha\"] for v in verdicts if v[\"stage\"]==\"review\" and v[\"verdict\"]==\"approve\")),gateRan=any(\"gate\" in(r[\"ran\"] or[]) for r in others),lastGate=gates[-1][\"verdict\"] if gates else None,lost=any(r[\"record\"] is None for r in others) or not all(r[\"follows\"] for r in others),ended=runs[-1][\"end_tip\"])\n except Exception:return {}")`,
    String.raw`run=lambda*c:call(c) if shutil.which(c[0]) else subprocess.CompletedProcess(c,127,"","not found: "+c[0]);plain=lambda l:re.sub(r"\x1b\[[0-9;]*m","",l)`,
    'target=lambda repo:("-R",repo) if repo else ()',
    'api=lambda repo:"repos/"+(repo or "{owner}/{repo}")',
    'viewed=lambda r,key:json.loads(r["view"].stdout)[key]',
    'opened=lambda r:json.loads(r["list"].stdout) if r["list"].returncode==0 and r["list"].stdout.strip() else []',
    'number=lambda r:next(iter([p["number"] for p in opened(r)]+[int(n) for n in re.findall(r"/pull/([0-9]+)",r["create"].stdout)]),None) if "create" in r else None',
    'titled=lambda r:r["item"].returncode==0 and r["item"].stdout.strip()',
    'opening=lambda item,branch,repo,file:(("list",("gh","pr","list","--head",branch,"--state","open","--json","number",*target(repo))),("item",("gh","api",api(repo)+"/issues/"+item,"--jq",".title")),("create",lambda r:("gh","pr","create","--head",branch,"--title",r["item"].stdout.strip(),"--body-file",file,*target(repo)) if not opened(r) and titled(r) else ("true",)),("check",lambda r:("aco","check",str(number(r))) if number(r) else ("true",)))',
    'steps=dict(wait=lambda:(("rate",("gh","api","rate_limit")),),open=opening,branch=lambda*word:(("branch",("git","branch","--show-current")),("top",("git","rev-parse","--show-toplevel")),("common",("git","rev-parse","--path-format=absolute","--git-common-dir")))+((("item",("gh","api",api(word[1])+"/issues/"+word[0],"--jq",".body")),) if word else ()),scope=lambda item,branch:(("before",("git","branch","--show-current")),("descends",("git","merge-base","--is-ancestor","refs/heads/"+branch,"HEAD")),("attach",lambda r:("git","checkout","-B",branch,"HEAD") if not r["before"].stdout.strip() and not r["descends"].returncode else ("true",)),("current",("git","branch","--show-current")),("push",lambda r:("git","push","origin",branch) if r["current"].stdout.strip()==branch else ("true",)),("remote",("git","rev-parse","origin/"+branch)),("head",("git","rev-parse","HEAD")),("behind",("git","merge-base","--is-ancestor","HEAD","origin/"+branch)),("parents",("git","rev-parse","HEAD^@")),("second_parent_in_main",("git","merge-base","--is-ancestor","HEAD^2","origin/main")),("brief",("aco","brief",item,"--json"))),record=lambda file:(("check",("aco","lane-record","check",file)),),begin=lambda item,run,*ref:((("start",("git","rev-parse","--verify",ref[0]+"^{commit}")),) if ref else ())+(("begin",lambda r:("aco","lane-record","begin",item,"--run",run,*(("--start-tip",r["start"].stdout.strip()) if ref else ()))),*steps["show"](item,run)),show=lambda item,run:(("lane",("aco","lane-record","show",item,"--json")),),recording=lambda file:(("add",("aco","recording","add",file)),),add=lambda item,file,run,ref,*stages:(("end",("git","rev-parse","--verify",ref+"^{commit}")),("add",lambda r:("aco","lane-record","add",item,file,"--run",run,"--end-tip",r["end"].stdout.strip(),"--ran",*stages))),sync=lambda:(("head",("git","rev-parse","HEAD")),("parents",("git","rev-parse","HEAD^@")),("main",("git","merge-base","--is-ancestor","origin/main","HEAD")),("conflict",("git","-c","core.quotePath=false","merge-tree","--write-tree","--name-only","--no-messages","HEAD","origin/main"))),fix=lambda start,paths,branch:(*steps["sync"]()[:3],("remote",("git","rev-parse","origin/"+branch)),*((f"diff{i}",("git","log","-p","--first-parent","--remerge-diff","--format=","%s..HEAD"%start,"--",p)) for i,p in enumerate(diffed)),("diffall",("git","log","-p","--first-parent","--remerge-diff","--format=","%s..HEAD"%start)),("tree",("git","rev-parse","HEAD^{tree}")),("mergetree",("git","merge-tree","--write-tree","HEAD^1","HEAD^2")),("merged",("git","-c","core.quotePath=false","log","--first-parent","--merges","--remerge-diff","--name-only","--format=","%s..HEAD"%start))),ci=lambda pr,repo,paths:(("view",("gh","api",api(repo)+"/pulls/"+pr,"--jq","{headRefOid:.head.sha,baseRefName:.base.ref,baseRepo:.base.repo.full_name}")),("changed",("gh","api",api(repo)+"/pulls/"+pr+"/files","--paginate","--slurp")),("headruns",lambda r:("gh","run","list","--commit",json.loads(r["view"].stdout)["headRefOid"],"--json","status,name","--limit","100",*target(repo))),("checks",("gh","pr","checks",pr,"--json","name,bucket,link",*target(repo))),("rules",lambda r:("gh","api",api(repo)+"/rules/branches/"+viewed(r,"baseRefName"))),("runs",lambda r:("gh","api",api(repo)+"/commits/"+viewed(r,"baseRefName")+"/check-runs","--paginate","--slurp"))))',
    'ran={"run":subprocess.CompletedProcess(("uuid",),0,uuid.uuid4().hex,"")} if step=="branch" else {}',
    '[ran.__setitem__(n,run(*(c(ran) if callable(c) else c))) for n,c in steps[step](*rest) if not any(ran[k].returncode for k in("view","start","end","begin","list","create") if k in ran)]',
    'checked=json.loads(ran["checks"].stdout) if step=="ci" and "checks" in ran and ran["checks"].returncode==0 else []',
    `verdict_jobs=[m[1] for c in checked if c["name"]==${JSON.stringify(VERDICT_CHECK)} and c["bucket"]=="fail" and (m:=re.search("/job/([0-9]+)",c.get("link") or ""))]`,
    'ran.update({"log":run("gh","run","view","--job",verdict_jobs[0],*target(rest[1]),"--log")} if verdict_jobs else {})',
    `ran.update({"door":run("quality","merge",viewed(ran,"baseRepo")+"#"+rest[0],"--head",viewed(ran,"headRefOid"),"--dry-run")} if verdict_jobs and all(c["name"] in(${JSON.stringify(VERDICT_CHECK)},${JSON.stringify(SONAR_CHECK)}) and c["bucket"]=="fail" for c in checked if c["bucket"] not in("pass","skipping")) else {})`,
    'brief=json.loads(ran["brief"].stdout) if "brief" in ran and ran["brief"].returncode==0 else None',
    'values={n:{"code":p.returncode,**({"err":e} if ((e:=" ".join(k for k in map(plain,p.stderr.splitlines()) if (k[:6]=="error:" if n=="door" else k[:5]!="hint:"))) or step!="ci") and (n!="log" or p.returncode) else {}),**({} if n in("brief","view","check","checks","rules","runs","log","door","changed","headruns","lane","rate","conflict","merged","item","list","descends","behind") else {"out":p.stdout.strip()[:100]} if n[:4]!="diff" else {"size":len(p.stdout.strip())})} for n,p in ran.items()}',
    'listed=lambda n,skip:list(dict.fromkeys(l for l in ran[n].stdout.splitlines()[skip:] if l))',
    'values.update(**({"conflict":dict(code=ran["conflict"].returncode,tree=(ran["conflict"].stdout.splitlines() or [""])[0],paths=listed("conflict",1)[:path_limit],count=len(listed("conflict",1)))} if "conflict" in ran and ran["conflict"].returncode else {}),**({"merged":dict(code=ran["merged"].returncode,paths=listed("merged",0)[:path_limit],count=len(listed("merged",0)))} if "merged" in ran and listed("merged",0) else {}))',
    'parsed=lambda n:json.loads(ran[n].stdout) if n in ran and ran[n].returncode==0 else None',
    'exhausted={n:r["reset"] for n,r in ((parsed("rate") or {}).get("resources") or {}).items() if r.get("remaining")==0}',
    'now=int(time.time());slept=max(0,min(max(exhausted.values())-now,sleep_most-int(time.monotonic()-start))) if exhausted and max(exhausted.values())-now<=sleep_within else 0;time.sleep(slept)',
    'values.update(**(dict(now=now,slept=slept,exhausted=sorted(exhausted),**({"reset":max(exhausted.values())} if exhausted else {})) if step=="wait" and "rate" in ran and ran["rate"].returncode==0 else {}))',
    'view,listing,rules,pages=parsed("view"),parsed("checks"),parsed("rules"),parsed("runs")',
    'listing=listing and sorted(listing,key=lambda c:(c["name"],c["bucket"]))',
    'latest_on_base={r["name"]:r for r in sorted((r for page in pages or [] for r in page["check_runs"] if r["status"]=="completed"),key=lambda r:(r.get("completed_at") or "",r["id"]))}',
    'failed_on_base={n for n,r in latest_on_base.items() if r["conclusion"]=="failure"}',
    'buckets={c["name"]:c["bucket"] for c in listing or []}',
    'contexts=None if rules is None else [c["context"] for r in rules if r["type"]=="required_status_checks" for c in r["parameters"]["required_status_checks"]]',
    'unmet={c:buckets.get(c,"missing") for c in contexts or [] if buckets.get(c,"missing")!="pass"}',
    'values.update({n:{**values[n],**x} for n,x in(("checks",None if listing is None else dict(count=len(listing),open=[dict(name=c["name"],bucket=c["bucket"]) for c in listing if c["bucket"] not in("pass","skipping")])),("rules",None if contexts is None else dict(required=unmet) if unmet else {})) if x is not None})',
    'unfinished=sorted({r["name"] for r in parsed("headruns") or [] if r["status"]!="completed"})',
    'values.update(**({"headruns":{**values["headruns"],"open":unfinished}} if unfinished else {}),**({"number":number(ran)} if step=="open" else {}))',
    'values.update(**(dict(head=view["headRefOid"],changed_index=[i for i,p in enumerate(received) if p in {f["filename"] for page in parsed("changed") or [] for f in page}],shared=[c["name"] for c in listing or [] if c["bucket"]=="fail" and c["name"] in failed_on_base]) if view else {}))',
    'values.update(**({"lane":{**values["lane"],**laneview(ran["lane"].stdout,rest[1])}} if "lane" in ran and ran["lane"].returncode==0 else {}))',
    String.raw`stripped=[re.sub(r"^[^\t]*\t[^\t]*\t\S+ ","",plain(l)) for l in ran["log"].stdout.splitlines()] if "log" in ran else [];values.update(**({"log":{**values["log"],"pull_only":any(re.search(r"^! red .*[0-9]+ (undeclared loosenings?|declarations? unmatched)\b",l) for l in stripped),"loosenings":any(re.search(r"^! red\b",l) and "only declared loosenings" in l for l in stripped)}} if "log" in ran else {}))`,
    'values.update(nonce=nonce,step=step,**({"unreachable":sorted(n for n,p in ran.items() if getattr(p,"down",0))} if any(getattr(p,"down",0) for p in ran.values()) else {}),**({"limited":sorted(n for n,p in ran.items() if getattr(p,"down",0) and limit.search(p.stderr))} if any(getattr(p,"down",0) and limit.search(p.stderr) for p in ran.values()) else {}),**(dict(claimed=(brief or {}).get("claim") is not None,surfaces=len(s) if isinstance(s:=(brief or {}).get("touched_surfaces"),list) else None) if "brief" in ran else {}))',
    // The item body quotes the word when it stands between quotation marks, whitespace runs folded to one space on both sides; only the outcome leaves the printer, never the body.
    String.raw`exec("def folded(s):return \" \".join(s.split())\nquotes=((\"\\\"\",\"\\\"\"),(\"\\u201e\",\"\\u201c\"),(\"\\u201c\",\"\\u201d\"))")`,
    'word=urllib.parse.unquote(rest[2]) if step=="branch" and len(rest)>2 else None',
    'values.update(**(dict(quoted=ran["item"].returncode==0 and any(o+folded(word)+c in folded(ran["item"].stdout) for o,c in quotes)) if word is not None and "item" in ran else {}))',
    `${ERROR_CUT_PYTHON};trim=lambda v,d:{k:(trim(w,d[k]) if isinstance(w,dict) and isinstance(d.get(k),dict) else w) for k,w in v.items() if d.get(k,trim)!=w};values=trim(values,json.loads(r"""${JSON.stringify(relayDefaults(step))}"""))`,
    'payload=json.dumps(values,ensure_ascii=True,separators=(",",":"),sort_keys=True)',
    'print("""{"crc":"%08x","v":%s}"""%(zlib.crc32(payload.encode()),payload))',
  ].join(';')
  // The printer takes the worktree first and the CRC32 of every argument before it last, checks it before its first command and changes into the worktree itself, so a retyped argument ends the command before any of the printer's commands ran.
  // A step may bring a command that must succeed first (the record step cuts its file from the transcript and compares its CRC32).
  const relayCommand = (...relayArgs) => { const received = [A.worktree, ...relayArgs.map(String)]; return `${before ? before + ' && ' : ''}python3 -c '${PRINTER}' ${[...received.map((argument) => shellQuoted(argument)), crc32(received.join('\0'))].join(' ')}` }
  const RELAY_ASK = 'run this one command line exactly as written with a Bash timeout of 300000 ms, without changing it or its directory, and return the line it prints unchanged as printed; when it prints no line, return its error output as printed:'
  const RELAY_LINE = /^\{"crc":"([0-9a-f]{8})","v":(.*)\}$/
  // The printer sorts checks.open by name and bucket, because the order of the listing decides nothing and a model that
  // tidies it must not fail the check: a mismatching line is read again with the list in the printer's order, in the printer's JSON form.
  const compareText = (a, b) => Number(a > b) - Number(a < b)
  const sortedListing = (values) => {
    const list = values?.checks?.open
    if (!Array.isArray(list)) return values
    const byNameThenBucket = (a, b) => compareText(a?.name, b?.name) || compareText(a?.bucket, b?.bucket)
    return { ...values, checks: { ...values.checks, open: [...list].sort(byNameThenBucket) } }
  }
  const printerPair = (value, key) => printerText(key) + ':' + printerText(value[key])
  const printerText = (value) => {
    if (Array.isArray(value)) return `[${value.map(printerText).join(',')}]`
    if (value && typeof value === 'object') return `{${Object.keys(value).sort(compareText).map(key => printerPair(value, key)).join(',')}}`
    return JSON.stringify(value).replace(/[^\x00-\x7f]/g, ch => String.raw`\u` + ch.codePointAt(0).toString(16).padStart(4, '0'))
  }
  // A model that copies a long line often miscounts the run of closing braces at its end; the CRC accepts only the count the printer wrote.
  const withAnyClosingBraces = (text) => {
    let bareLength = text.length
    while (bareLength > 0 && text[bareLength - 1] === '}') bareLength--
    const bare = text.slice(0, bareLength)
    return Array.from({ length: text.length - bare.length + 2 }, (_, count) => bare + '}'.repeat(count))
  }
  const PRINTED = { type: 'string', description: 'the one line the command printed, character for character as printed; when it printed no line, its error output' }
  const FIX = {
    type: 'object',
    required: ['mergeResolvedLaneConflict', 'files', 'disputed', 'regression', 'blocked'],
    properties: {
      mergeResolvedLaneConflict: { type: 'boolean' },
      files: { type: 'array', items: { type: 'string' } },
      disputed: {
        type: 'array',
        description: 'findings you did not fix because the evidence contradicts them',
        items: { type: 'object', required: ['finding', 'where', 'text', 'counterEvidence'], properties: { finding: { type: 'integer', minimum: 1, description: 'the number of the blocking finding in the list you were given' }, where: { type: 'string' }, text: { type: 'string' }, counterEvidence: { type: 'string' } } },
      },
      resolved: {
        type: 'array',
        description: 'fold-ins you found already done: left in the worktree by an earlier fixer whose fix was not accepted, or already satisfied by the lane tip, each by its number in the fold-in list (foldIn); a blocking finding the tip already meets carries its number (finding)',
        items: { type: 'object', required: ['where', 'text', 'evidence'], properties: { finding: { type: 'integer', minimum: 1, description: 'the number of the blocking finding in the list you were given' }, foldIn: { type: 'integer', minimum: 1, description: 'the number of the fold-in in the list you were given' }, where: { type: 'string' }, text: { type: 'string' }, evidence: { type: 'string', description: 'the test, probe cell or line that already satisfies it' } } },
      },
      declined: { type: 'array', description: `fold-ins you leave undone because they do not meet the in-place rule (${IN_PLACE_RULE}); each by its number in the fold-in list (foldIn) with the reason`, items: { type: 'object', required: ['foldIn', 'reason'], properties: { foldIn: { type: 'integer', minimum: 1, description: 'the number of the fold-in in the list you were given' }, where: { type: 'string' }, reason: { type: 'string' } } } },
      outside: { type: 'array', description: 'blocking findings and fold-ins you answered by editing the item body or the pull request body or posting an item comment, with no commit: a blocking finding by its number in the blocking list (finding), a fold-in by its number in the fold-in list (foldIn), and the body section or comment URL (where)', items: { type: 'object', required: ['where'], properties: { finding: { type: 'integer', minimum: 1 }, foldIn: { type: 'integer', minimum: 1 }, where: { type: 'string' } } } },
      regression: {
        type: 'array',
        description: "empty only when no blocking finding needs a proof; otherwise every test you add, strengthen or keep for a blocking finding, and every probe cell you run for it, under that finding's number in the blocking list you were given",
        items: { type: 'object', required: ['finding', 'test', 'before', 'after'], properties: { finding: { type: 'integer', minimum: 1, description: 'the number of the blocking finding in the list you were given' }, resolution: { type: 'string', enum: ['removed'], description: 'for a finding of any kind whose fix only deletes dead code or a test that pins no behaviour, instead of changing behaviour or adding a test' }, test: { type: 'string' }, before: TEST_STATE, after: TEST_STATE, notRun: { type: 'string', description: 'required when before or after is not run, except for a test-gap whose test passed after the fix and names a mutation: why this machine could not run the test (a refused command, a machine another lane holds); CI on the pushed tip is its proof' }, mutation: { type: 'string', description: 'for a test-gap finding: the production change, made and reverted, under which the test fails; it goes here and not inside test' } } },
      },
      noBehaviourChange: { type: 'array', items: { type: 'integer', minimum: 1 }, description: 'the numbers of the blocking findings whose fix changes no behaviour of the code (formatting, lint, a ratchet baseline, a clone pair, a coverage floor, a code-smell rule, an ID marker); leave out a finding whose fix changes behaviour, and list none when unsure' },
      briefMet: { type: 'boolean', description: `true only when the one finding is the unfinished checkpoint of the build brief (where "${CHECKPOINT_FINDING_WHERE}") and the checkpoint already meets the brief with its checks green, so you changed nothing` },
      body: { type: 'string', description: 'only while the pull request does not exist and your fix changes what its proof says: the whole amended proof text, without Work-Item or Closes lines' },
      summary: { type: 'string' }, blocked: { type: 'boolean' }, blockedReason: { type: 'string' },
    },
  }
  const SYNC_ANSWER = { properties: { note: { type: 'string', description: 'what stopped the merge: the conflicting paths, or the failed command and its output' } } }
  const CHECKPOINT_ANSWER = {
    required: ['work'],
    properties: {
      work: { type: 'boolean', description: 'true when the worktree held commits past the start ref or uncommitted work, so there is something to checkpoint' }, note: { type: 'string', description: 'what stopped the checkpoint: the failed command and its output' },
    },
  }
  const git = `git -C '${A.worktree}'`

  // The step runs where a builder or fixer ended without a result: it saves what they left, and the printer then reports the tip.
  function checkpointBrief({ facts, stage, startRef, branch, item }) {
    const who = stage === 'build' ? 'builder' : 'fixer'
    return `${facts}\nThe ${who} of this lane ended without a result and may have left work in the worktree. Save it and change no file: run each command exactly as written, with its -C option. ` +
      `Run \`${git} status --porcelain\` and \`${git} log --oneline ${startRef}..HEAD\`. When both print nothing, there is nothing to save: set work to false and run no command more. ` +
      `Otherwise set work to true, run \`${git} add -A\` (never a path outside the worktree, never \`-f\`), and when \`${git} diff --cached --quiet\` exits 1 run ` +
      `\`${git} commit -m 'Unfinished checkpoint of the ${who} of #${item}'\`. Run \`${git} push origin '${branch}'\`. Open no pull request. ` +
      `A command that fails: stop, and put the command and its output in note. Last, whatever happened,`
  }

  function fixerBrief({ facts, branch, pr, pullBody, tip, source, round, blocking, foldIns }) {
    const task = blocking
      ? `Then answer exactly these blocking findings from ${source}, and nothing else:\n${blocking}`
      : FOLLOWUPS_ONLY_TASK
    const foldInBrief = foldIns
      ? `\n\nAlso fold in these follow-ups, only because each sits in a file this lane already changed and cannot change behaviour; one commit for all of them. ` +
      `One that is already done — left in the worktree by an earlier fixer, or already satisfied by the lane tip — you do not redo; list it in resolved with its evidence (the test, probe cell or line that satisfies it), under its fold-in's number in foldIn. ` +
      `One that the item body, the pull request body or an item comment answers goes in outside under its fold-in's number in foldIn; commit nothing for it. One that does not meet the in-place rule (${IN_PLACE_RULE}) you leave undone and list in declined with the reason, under its fold-in's number in foldIn. When that leaves you nothing to change, change nothing:\n${foldIns}`
      : ''
    const mergeBrief = mergeInstruction(blocking, isCiRound(round))
    const bodyDuty = pr
      ? 'patch the PR body where it became false or where a finding is about it (REST PATCH with --input, never gh pr edit --body-file); a finding the item body, the pull request body or an item comment answers goes in outside under its number in finding, and commit nothing for it.'
      : `the pull request does not exist yet and you never create it: where your fix makes its proof false or a finding is about it, return the whole amended text in body, without Work-Item or Closes lines; a finding the item body or an item comment answers goes in outside under its number in finding, and commit nothing for it. The text now:\n${pullBody}\n`
    const answersBrief = A.answers ? `The head's answers on findings it settled, to read before you answer one of them:\n${A.answers}\n` : ''
    return (
      `${facts}\nYou are a fresh fixer for ${fixerSubject(pr, branch)} (lane tip ${tip}). ${mergeBrief} ${stoppedStepFacts(tip)} Commit each finding as soon as it is green. A blocking finding the lane tip already meets (for example by an earlier fixer's commit) is not redone: list it in resolved with its evidence, under its finding's number. List in noBehaviourChange the number of each blocking finding whose fix changes no behaviour of the code, and only those. Then commit what is green and return what is left in blockedReason with blocked true. ${task}${foldInBrief}\n\n` +
      `Each finding names the rule it breaks and its evidence. ${WHOLE_FILE_FINDING_RULE} Check the evidence yourself first. If it does not hold — the rule is not broken, or the evidence is wrong — ` +
      `do not change code for it: list it in disputed with your counter-evidence, under its finding's number. Report every test you add, strengthen or keep for a blocking finding, and every probe cell you run for it, in regression under that finding's number in the list above; the number counts only for the blocking list, ${PROBE_REPORT_RULE}; a follow-up needs no regression entry. Run the mutation you name, do not reason about it. ` +
      `A defect's test fails before your fix and passes after it; a defect with a test draft needs one. A defect in test code (hygiene) needs no regression test: the diff is its proof. before and after each say whether the test passed, failed or was not run on this machine; a test not run carries its reason in notRun, and the delta re-check judges it from its text while CI on the pushed tip runs it. A test-gap finding means a behaviour has no test, the code is already right, and it always needs a test: it passes before and after, ` +
      `so name in the mutation field (not inside test) the production change, made and reverted, under which the test fails; a test that fails on the pre-fix code counts as such a mutation (before failed). When a finding is answered by deleting dead code or a test that pins no behaviour (a test-gap's vacuous cell, an unreachable guard), no test is needed: report resolution removed and commit the removal: the lane reads its diff from your commits, so do not copy it. No failing-first or passing-after bar applies. A fix that changes behaviour is no removal and keeps its test. A docs finding needs no test. When the only finding is that the pull request conflicts with main, the merge is the whole fix. ` +
      `Otherwise one commit per finding. Push with \`${git} push origin '${branch}'\`, ${bodyDuty} A finding answered by editing the item body${pr ? ' or the pull request body' : ''} is reported in outside, never as removed; removed is only for code or a test deleted in your commits.${acoCheckDuty(pr)} ` +
      answersBrief +
      `Return files: the output of \`${git} log --name-only --format= --first-parent --remerge-diff ${tip}..HEAD\` (of \`${git} diff --name-only ${tip}..HEAD\` when mergeResolvedLaneConflict is true). Last, whatever happened,`
    )
  }

  // What a proof still has to show for the finding it names, or null when it shows it. A test-gap's code was already
  // right, so its test passes after the fix and pins the behaviour when a mutation, or the pre-fix code, makes it fail. Dead code or a test that pins nothing may be removed instead, for a finding of any kind, with the size of the diff of its path (of the whole range when the finding names no path or its path carries no diff) in the fixer's commits as the proof.
  function proofGap(proof, finding, outsideAnswered) {
    const kind = finding.kind
    if (proof.resolution === 'removed') return outsideAnswered || proof.removal?.size > 0 ? null : `the removal for ${finding.where} carried no diff; an answer written into the item body or the pull request body belongs in outside, never in removed`
    if (kind === 'docs') return null
    if (proof.after === TEST_STATES.failed) return kind === 'test-gap' ? testGapProofGap(proof, finding) : 'a regression test did not pass after its fix'  // a test that ran and failed stops the fix, whatever else is not run
    if (!needsProof(finding) && proof.after === TEST_STATES.passed) return null  // its diff is the proof: no failing test before the fix exists to report, so an unexplained not-run before is no gap
    if (isNotRun(proof) && !provenByMutation(proof, finding)) return proof.notRun?.trim() ? null : `a test for ${finding.where} was not run and names no reason in notRun`  // with a reason it reaches the delta re-check as a note, see notRunNote
    if (kind === 'test-gap') return testGapProofGap(proof, finding)
    return proof.before !== TEST_STATES.failed ? 'a regression test did not fail before its fix' : null  // a defect with a test draft, after is passed here: a failed or not-run test returned above
  }

  // Whether a fix must prove the finding with a test: a test-gap is nothing but a missing test, a defect's test draft
  // asks for one, and a docs finding needs none even when a draft came with it.
  const needsProof = (finding) => finding.kind === 'test-gap' || (finding.kind === 'defect' && Boolean(finding.testDraft))

  // A proof counts only for the blocking finding whose list number it names; any other number (a fold-in's, say) is not checked.
  const proves = (proof, index) => Number.isInteger(proof.finding) && proof.finding === index + 1

  // Each proof paired with the blocking finding it names and what it still lacks. A finding another proof covers
  // without a gap counts as proven, so a proof with a gap beside it is only supporting evidence.
  function judgedProofs(fixed, blocking) {
    const judged = fixed.regression.flatMap(proof => blocking.map((finding, index) => ({ proof, finding, index })).filter(({ index }) => proves(proof, index)).map(({ finding, index }) => ({ proof, finding, index, gap: proofGap(proof, finding, answeredOutsideFinding(fixed, index)) })))
    const provenIndexes = new Set(judged.filter(({ gap }) => !gap).map(({ index }) => index))
    return judged.map((entry, position) => ({ ...entry, proven: provenIndexes.has(entry.index), actedOn: judged.slice(position + 1).some(later => later.index === entry.index && !later.gap) }))
  }

  // A removal answers a finding only if the reviewer agrees what was removed was dead or pinned nothing.
  // A proof with a gap beside a valid proof for its finding reaches the raiser as a note, so it can judge whether the proof misleads.
  const removalNote = ({ proof, finding }) => {
    const { range, path, untouchedPath, size } = proof.removal
    const pathArgument = path ? ` -- ${path}` : ''
    const wholeRangeReason = untouchedPath ? `${untouchedPath} carries no diff` : 'the finding names no path'
    const scope = path ? '' : `, the whole range, because ${wholeRangeReason}`
    return `\nThe fixer answered ${finding.where} by removing code or a test instead of changing behaviour; judge whether what was removed was dead or pinned no behaviour. Read the removal yourself: git log -p --first-parent --remerge-diff ${range}${pathArgument} (${size} characters${scope}).`
  }
  const supportingNote = ({ proof, finding, gap }) => `\nThe fixer also offered the test ${proof.test} for ${finding.where}, though it shows less than the bar: ${gap}; judge whether it misleads.`
  // The half of a proof the fixer did not run, for the raiser to judge from the test's text; CI on the tip runs the test.
  const notRunNote = ({ proof, finding }) => {
    const mutation = (proof.mutation || '').trim()
    const namedMutation = mutation ? `"${mutation}"` : 'it names'
    const unrunHalf = finding.kind === 'test-gap' ? `fails under the mutation ${namedMutation}` : 'fails on the pre-fix code'
    const unrunHalves = [proof.before === TEST_STATES.notRun && unrunHalf, proof.after === TEST_STATES.notRun && 'passes after the fix'].filter(Boolean).join(' and ')
    return `\nThe fixer did not run the test ${proof.test} for ${finding.where} (${proof.notRun.trim()}); read its text and judge the half that was not run: it ${unrunHalves}.`
  }
  const misplacedMutationNote = ({ proof, finding }) => `\nThe fixer offered the test ${proof.test} for ${finding.where} and named no mutation in the mutation field; read its text and judge whether it names a mutation, made and reverted, under which the test fails.`
  const proofNotes = (fixed, blocking) => judgedProofs(fixed, blocking).map(entry => {
    if (!entry.gap && !isNotRun(entry.proof) && entry.proof.resolution !== 'removed' && namesNoMutationField(entry.proof, entry.finding)) return misplacedMutationNote(entry)
    if (isNotRun(entry.proof) && needsProof(entry.finding) && entry.proof.notRun?.trim()) return notRunNote(entry)  // without its reason the proof is already refused in proofGap
    if (entry.proof.resolution === 'removed' && !entry.gap && entry.proof.removal?.size > 0) return removalNote(entry)
    return entry.gap && entry.proven ? supportingNote(entry) : ''
  }).join('')

  // The fixer's proofs judged against the blocking findings it was given, each with its kind: the rejection that stops the fix (the finding numbers it
  // names count from 1) or null, and the notes the raiser reads next to the delta.
  function judgeProofs(fixed, blocking) {
    // A proof red after the fix is evidence against the fix, even beside a valid proof, unless a later entry for the same finding is a valid proof: the fixer acted on that probe, and its last entry is the proof.
    const gaps = judgedProofs(fixed, blocking).filter(checked => checked.gap && (!checked.proven || (checked.proof.after !== TEST_STATES.passed && !checked.actedOn)))
    const unproven = blocking.map((finding, index) => ({ finding, index })).filter(({ finding, index }) => needsProof(finding) && !fixed.regression.some(r => proves(r, index)))
    let proofRejection = null
    if (gaps.length) proofRejection = { reason: [...new Set(gaps.map(checked => checked.gap))].join('; '), regression: gaps.map(checked => checked.proof), findingNumbers: gaps.map(checked => checked.index + 1) }
    else if (unproven.length) proofRejection = { reason: 'a test-gap finding or a defect with a test draft got no regression test: ' + unproven.map(({ finding, index }) => (index + 1) + '. ' + finding.where).join(', '), findingNumbers: unproven.map(({ index }) => index + 1) }
    return { proofRejection, proofNotes: proofNotes(fixed, blocking) }
  }

  // A batch of CI findings only, every one disputed with counter-evidence and nothing committed, is a flake the lane re-runs once before the head sees it.
  function isFlakeDispute(fixed, blocking) {
    if (A.flakeRerunUsed || A.round !== ROUND.ci || !fixed.unchanged) return false
    return blocking.every((_, index) => fixed.disputed.some(d => proves(d, index) && d.counterEvidence.trim()))
  }
  const disputeFlakes = (fixed, blocking) => fixed.disputed.filter(d => blocking.some((_, index) => proves(d, index))).map(d => ({ where: blocking[d.finding - 1].where, text: `${d.text} (a flake; the fixer's counter-evidence: ${d.counterEvidence})`, owner: 'distributor', stage: 'ci' }))
  // The evidence the fixer gave for a fold-in it found already done, or undefined without any.
  const satisfiedEvidence = (fixed, foldIn, index) => answerFor(fixed.resolved, index).find(r => (r.evidence || '').trim())?.evidence
  // The reason the fixer gave for leaving a fold-in undone, or undefined without one.
  const declinedReason = (fixed, foldIn, index) => answerFor(fixed.declined, index).find(d => d.reason.trim())?.reason
  // An unchanged tip is a fix only when there are no blocking findings and every fold-in is proven already satisfied or declined with its reason.
  const everyFoldInSettled = (fixed, blocking, foldIn) => !blocking.length && foldIn.length > 0 && foldIn.every((f, index) => satisfiedEvidence(fixed, f, index) || declinedReason(fixed, f, index))
  // An unchanged tip is a fix too when every blocking finding is answered in the pull request body or an item comment and every fold-in
  // is answered there or proven already satisfied; at least one answer outside the tree is what the re-check then reads.
  const outsideAnswers = (fixed) => (fixed.outside || []).filter(o => o.where.trim())
  // A removal the same answer also lists in outside, on an unchanged tip, is that outside answer.
  const answeredOutsideFinding = (fixed, index) => fixed.unchanged && outsideAnswers(fixed).some(o => o.finding === index + 1)
  const answeredOutside = (fixed, blocking, foldIn) => {
    const answers = outsideAnswers(fixed)
    const blockingAnswered = blocking.every((_, index) => answers.some(o => o.finding === index + 1))
    const foldInAnswered = foldIn.every((f, index) => answerFor(answers, index).length > 0 || satisfiedEvidence(fixed, f, index) || declinedReason(fixed, f, index))
    const anyAnswer = blocking.length > 0 || foldIn.some((_, index) => answerFor(answers, index).length > 0)
    return anyAnswer && blockingAnswered && foldInAnswered
  }
  // An unchanged tip is a fix too when the fixer proves every blocking finding of the carried round already met by the lane tip (an earlier fixer's commits); only that round's answer reaches a review.
  const everyBlockingResolved = (fixed, blocking) => Boolean(A.carried) && blocking.length > 0 && blocking.every((_, index) => (fixed.resolved || []).some(r => proves(r, index) && (r.evidence || '').trim()))
  // Why a fixer's answer does not count as a fix, or null when it does.
  function fixRejection(fixed, blocking, foldIn) {
    const { findingNumbers, ...rejection } = fixed.proofRejection ?? {}
    if (findingNumbers) return { ...rejection, lastBlocking: findingNumbers.map(number => blocking[number - 1]) }
    // Settled fold-ins leave the lane at the held tip; a round without blocking findings asks for no merge of main, so a merge there is unasked work.
    if (fixed.unchanged) return everyFoldInSettled(fixed, blocking, foldIn) || answeredOutside(fixed, blocking, foldIn) || everyBlockingResolved(fixed, blocking) || checkpointMet(fixed, blocking) ? null : { reason: 'the fixer changed nothing', lastBlocking: blocking }
    const mergeWasTheFinding = blocking.length === 1 && blocking[0].where === MERGEABLE_WHERE
    if (fixed.mergeOnly && !mergeWasTheFinding) return { reason: 'the fixer only merged main and fixed nothing', lastBlocking: blocking }
    return null
  }
  // A fixer may report absolute paths; an absolute path once hid a production change and skipped the gate.
  const worktreeRelative = (files) => files.map(f => repoRelative(f, [A.worktree]))

  // A removal is judged by the size of the diff the printer measured in the fixer's commits, for the path of the finding its proof names, or for the whole range when that finding names no path or its path carries no diff (a check may report where a rule is declared, not where it broke); the raiser reads the diff itself.
  function withReadRemovals(regression, blocking, values, range) {
    const removalOf = (proof) => {
      const finding = blocking[proof.finding - 1]
      const path = finding ? A.findingPath(finding.where) : ''
      const ofPath = path ? values[`diff${A.sentPaths.indexOf(path)}`] : null
      const untouched = path && !ofPath?.size
      const measured = path && !untouched ? ofPath : values.diffall
      return { size: measured.size, path: untouched ? '' : path, untouchedPath: untouched ? path : '', range }
    }
    return regression.map(proof => proof.resolution === 'removed' ? { ...proof, removal: removalOf(proof) } : proof)
  }

  // A merge of main onto the held tip changes nothing of the lane only when its tree is the one git itself produces for its parents;
  // a merge git cannot merge cleanly (non-zero exit) holds a resolved conflict, and a tree that differs holds an edit inside the merge commit.
  const cleanMerge = (values) => values.mergetree?.code === 0 && values.tree?.code === 0 && Boolean(values.tree.out) && values.mergetree.out.split('\n')[0] === values.tree.out
  // The facts of a fixer's answer against the tip it started from and the outcome they decide: flake, disputed, rejected or accepted.
  // The lane acts on the outcome and keeps its own state; the relay line is read and no git command failed before this runs.
  function judgeFix(answer, values) {
    const blocking = A.findings
    const foldIn = A.foldInEntries
    const heldTip = A.tip
    const facts = { ...answer, ...Object.fromEntries(['outside', 'disputed', 'resolved', 'declined'].filter(key => answer[key]).map(key => [key, relativeEntries(answer[key], A.roots)])), regression: withReadRemovals(answer.regression || [], blocking, values, `${heldTip}..${values.head.out}`), tip: values.head.out, heldTip, unchanged: sameCommit(values.head.out, heldTip), unpushed: !sameCommit(values.remote.out, values.head.out), mergeOnly: mergedOnto(values, heldTip) && cleanMerge(values), mergedPaths: values.merged.paths ?? [], mergedCut: (values.merged.count ?? 0) > (values.merged.paths ?? []).length }
    const { proofRejection, proofNotes } = judgeProofs(facts, blocking)
    const fixed = { ...facts, proofRejection, proofNotes }
    const relative = worktreeRelative(fixed.files)
    const disputed = fixed.disputed.length > 0
    const rejection = disputed ? null : fixRejection(fixed, blocking, foldIn)
    const flake = disputed && isFlakeDispute(fixed, blocking)
    let outcome = 'accepted'
    if (flake) outcome = 'flake'
    else if (disputed) outcome = 'disputed'
    else if (rejection) outcome = 'rejected'
    return {
      ...facts,
      proofNotes,
      outcome,
      flakes: flake ? disputeFlakes(fixed, blocking) : [],
      rejection,
      outsidePaths: relative.filter(f => f.startsWith('/')),
      touchesProduction: Boolean(fixed.mergeResolvedLaneConflict) || relative.some(path => isProduction(path, A.productionPaths)),
      answeredOutside: fixed.unchanged && answeredOutside(fixed, blocking, foldIn),
      checkpointMet: fixed.unchanged && checkpointMet(fixed, blocking),
      settled: everyFoldInSettled(fixed, blocking, foldIn),
      foldInDeclined: Object.fromEntries(foldIn.map((f, index) => [f.where, declinedReason(fixed, f, index)]).filter(([, reason]) => reason)),
      foldInEvidence: Object.fromEntries(foldIn.map((f, index) => [f.where, satisfiedEvidence(fixed, f, index)]).filter(([, evidence]) => evidence)),
    }
  }

  // The sync step and the fix step have an agent that works before the printer runs: each brings its own brief and the schema of the report that brief asks for.
  const ANSWER_KINDS = {
    sync: { schema: SYNC_ANSWER, brief: (input) => syncBrief({ ...input, git }) },
    checkpoint: { schema: CHECKPOINT_ANSWER, brief: checkpointBrief },
    fix: { schema: FIX, brief: fixerBrief },
  }
  const answerKind = ANSWER_KINDS[A.answerKind]
  const answerSchema = answerKind?.schema || {}
  const brief = answerKind ? answerKind.brief(A) : A.brief

  // The failing findings of checks main does not share, and every finding that names a file the lane changed: a shared check's red entries and findings named by it are left out otherwise.
  function ownFailing({ shared, red = [], failing = [], files = [] }) {
    const sharedFindingKeys = new Set(red.filter(job => shared.includes(job.name)).flatMap(job => job.findings.map(entry => `${entry.where}\n${entry.rule}`)))
    const inChangedFile = entry => files.includes(A.findingPath(entry.where))
    return failing.filter(entry => inChangedFile(entry) || (!sharedFindingKeys.has(`${entry.where}\n${entry.rule}`) && ![entry.where, String(entry.rule).replace(CI_CHECK_RULE_PREFIX, '')].some(name => shared.includes(name))))
  }

  const readFailure = (read, command) => read.code === 0 ? null : `${command} exited ${read.code}: ${read.err ?? ''}`

  // An accepted dry run settles the verdict whatever its log says, so only another outcome needs the log read.
  const verdictLogError = (jobLog, door) => {
    if (jobLog?.code === 0 || door?.code === 0) return null
    const reason = jobLog ? jobLog.err || `gh run view exited ${jobLog.code}` : 'it has no job link'
    return `the verdict check is red on head and on the base tip, but its job log could not be read: ${reason}`
  }

  // The first reason the ci step's readings cannot prove the state, in words.
  const ciReadError = ({ runsError, changedError, rulesError, verdictLogError: logError }) => [
    runsError && `the workflow runs of the pull request head could not be read: ${runsError}`,
    changedError && `the changed files of the pull request could not be listed: ${changedError}`,
    rulesError && `the required checks of the base branch could not be read: ${rulesError}`,
    logError,
  ].find(Boolean)

  // What the lane reads from the ci step: the head, the red shared with main, the red a fixer may not remove, why the listing does not prove green, and the watcher's verdict corrected by the printed listing.
  function readCi({ checks, rules, headruns, changed, head, shared: sharedByName, files, log: jobLog, door }) {
    // The verdict collects many causes under one name: a pull-request-only cause in its closing line is the lane's own, whatever main's red.
    const sharedGate = sharedByName?.includes(VERDICT_CHECK)
    const shared = sharedGate && jobLog?.pull_only ? sharedByName.filter(name => name !== VERDICT_CHECK) : sharedByName
    // The printer reads a job log only for the red verdict check; its values name the red a fixer may not remove and the cause only a pull request has.
    const listed = unprovenGreen({ checks, rules })
    const open = checks.open
    const watched = A.watched
    // A re-run watches only the jobs it re-ran: its green leaves a red shared with main in the listing, which stays red, not unproven.
    const sharedRerun = Boolean(A.rerun) && watched.green && open.length > 0 && open.every(c => c.bucket === 'fail' && shared?.includes(c.name))
    // Unfinished CI is no finding: a watcher entry the listing does not back (nothing failed, something still runs) waits unless it is the merge conflict.
    const missingRequired = missingRequiredChecks(checks, rules)
    const stillRunning = open.some(c => c.bucket === 'pending') || (headruns.open || []).length > 0 || missingRequired.length > 0
    const failing = watcherDecides({ watched, sharedRerun, open, stillRunning }) ? watched.failing : failedCheckFindings(open)
    const withheld = withheldAdvisory(A.findingPath, failing, files)
    const ownRed = ownFailing({ shared, red: watched.red, failing: failing.filter(entry => !withheld.includes(entry)), files })
    const onlyLate = onlyLateChecks({ watched, sharedRerun, open, rules, missingRequired })
    const green = watched.green && !sharedRerun && !onlyLate
    const unproven = green || onlyLate ? listed : null
    const rulesError = readFailure(rules, 'gh api')
    const runsError = readFailure(headruns, 'gh run list')
    const changedError = readFailure(changed, 'gh api')
    const proven = green && !unproven && !rulesError && !runsError && !changedError
    const names = failing.map(f => `"${f.where}"`).join(', ')
    const state = ciState(proven, names)
    const settled = green || failing.length || open.some(c => c.bucket === 'fail')
    const pending = settled ? null : pendingReason([...open.filter(c => c.bucket === 'pending').map(c => c.name), ...(headruns.open || []), ...missingRequired], noCheckDelivered(checks, headruns))
    const readError = ciReadError({ runsError, changedError, rulesError, verdictLogError: sharedGate ? verdictLogError(jobLog, door) : null })
    return withDoor({
      head, shared, withheld, failing, ownRed, green, unproven, readError, pending, proven,
      verdict: ciVerdict(proven, pending),
      sharedOnly: shared.length + withheld.length > 0 && ownRed.length === 0,
      state,
    }, { door, open, jobLog })
  }

  // The head and main commands of the sync and fix steps: head must exit 0, and main (merge-base --is-ancestor) exits 0 or 1.
  const gitCommandFailed = (values) => values.head && values.main ? values.head.code !== 0 || ![0, 1].includes(values.main.code) : undefined

  // The values of a relay line, or why the line cannot be trusted: checked as text first (shape, CRC32), parsed after.
  // A caller stops at the stage of the step that ran the printer, so an unreadable scope line stops at scope, because it
  // proves nothing about the push; push is only for a readable line that shows the push failed or the remote lacks the tip.
  function readRelay(printed, nonce) {
    const match = RELAY_LINE.exec((printed || '').trim())
    if (!match) return { problem: 'is not a relay line' }
    const printedPayload = withAnyClosingBraces(match[2]).find(text => crc32(text) === match[1])
    let values
    try { values = JSON.parse(printedPayload ?? match[2]) } catch { return printedPayload === undefined ? { problem: 'fails its CRC check' } : { problem: 'does not hold JSON' } }
    if (printedPayload === undefined && crc32(printerText(sortedListing(withoutDefaults(relayDefaults(step), values)))) !== match[1]) return { problem: 'fails its CRC check' }
    if (values?.nonce !== nonce) return { problem: `carries the nonce ${values?.nonce}, not ${nonce}` }
    values = withDefaults(relayDefaults(step), values)
    if (values.step !== step) return { problem: `carries the step ${values.step}, not ${step}` }
    const complete = step === 'ci' ? { files: values.changed_index.map(position => A.sentPaths?.[position]).filter(Boolean), ...values } : values
    return { values: complete, commandFailed: gitCommandFailed(complete), unreachable: unreachableReason(complete), ...(step === 'ci' && complete.view.code === 0 && { ci: readCi(complete) }) }
  }

  const answer = await agentAnswer(`${A.delegatedLine}\n${brief} ${RELAY_ASK}\n${relayCommand(step, ...relayArgs)}`, {
    label, phase: phaseName,
    schema: { type: 'object', required: ['printed', ...(answerSchema.required || [])], properties: { printed: PRINTED, ...answerSchema.properties } },
    ...agentOptions,
  })
  if (!answer) return null
  // Only a readable line of a fixer that was not blocked and ran no failed git command is judged.
  const fixJudgement = (fixerAnswer, readLine) => A.answerKind === 'fix' && !fixerAnswer.blocked && !readLine.problem && !readLine.commandFailed ? judgeFix(fixerAnswer, readLine.values) : {}
  const read = readRelay(answer.printed, nonce)
  if (!read.problem) return { ...answer, ...read, ...fixJudgement(answer, read) }

  // An agent that copied the line badly is asked once more, by an agent that only runs the printer: the printer reads the state that is there now, and the CRC and the nonce still guard the second line.
  log(`${label} relayed an unreadable line (${read.problem}); reading it once more: ${String(answer.printed).slice(0, 300)}`)
  const second = await agentAnswer(`${A.delegatedLine}\n${RELAY_ASK}\n${relayCommand(step, ...relayArgs)}`, {
    label: `${label}-reread`, phase: phaseName,
    schema: { type: 'object', required: ['printed'], properties: { printed: PRINTED } },
    ...reread,
  })
  const secondRead = second ? readRelay(second.printed, nonce) : read
  return secondRead.problem ? { ...answer, ...read, problem: `${read.problem}${failureSeen(answer.printed)}` } : { ...answer, printed: second.printed, ...secondRead, ...fixJudgement(answer, secondRead) }
}

const isNotRun = (proof) => proof.before === TEST_STATES.notRun || proof.after === TEST_STATES.notRun

function testGapProofGap(proof, finding) {
  if (proof.after !== TEST_STATES.passed) return `a test-gap test for ${finding.where} did not pass after the fix`
  if (!(proof.test || '').trim()) return `a test-gap test for ${finding.where} has no text and named no mutation`
  return null
}

// A passing test-gap proof with neither a mutation nor a failing-before run: the raiser judges from the test text whether it names the mutation.
const namesNoMutationField = (proof, finding) => finding.kind === 'test-gap' && proof.after === TEST_STATES.passed && proof.before !== TEST_STATES.failed && !(proof.mutation || '').trim()

// Why the ci step could not read GitHub, or '' when it could: a network error or timeout, and the commands the rate limit refused on every try.
function unreachableReason(complete) {
  if (!complete.unreachable?.length) return ''
  const limitedNote = complete.limited?.length ? ` GitHub's rate limit refused ${complete.limited.join(', ')} on every try.` : ''
  return `GitHub is unreachable: ${complete.unreachable.join(', ')} failed with a network error, or timed out, after the retries a network error gets (a timeout is not retried).${limitedNote}`
}

const watcherDecides = ({ watched, sharedRerun, open, stillRunning }) => {
  const unbackedFinding = stillRunning && !open.some(c => c.bucket === 'fail') && !watched.failing?.some(f => f.where === MERGEABLE_WHERE)
  return !sharedRerun && (watched.green || (watched.failing?.length && !unbackedFinding))
}
// A required check that appears only after the others finished is missing from a readable listing, which is pending, not red.
const missingRequiredChecks = (checks, rules) => !checks.count ? [] : Object.entries(rules.required || {}).filter(([, bucket]) => bucket === 'missing').map(([name]) => name)
// gh pr checks exits 1 with "no checks reported" when the head has no check at all; an empty listing exits 0.
const noCheckDelivered = (checks, headruns) => {
  const noCheckListed = checks.code === 0 || (checks.code === 1 && /no checks reported/.test(checks.err || ''))
  return noCheckListed && !checks.count && !(headruns.open || []).length
}
const onlyLateChecks = ({ watched, sharedRerun, open, rules, missingRequired }) => watched.green && !sharedRerun && open.length === 0 && missingRequired.length > 0 && missingRequired.length === Object.keys(rules.required).length

// Why the CI read is pending: the names still waiting, or that no check registered within the delivery bound, or null when none waits.
function pendingReason(waiting, undelivered) {
  if (undelivered && !waiting.length) return 'No CI check registered on the head within the delivery bound of about 20 minutes after the push; GitHub delivered no run.'
  const names = [...new Set(waiting)].map(name => `"${name}"`)
  return names.length ? `CI has not finished and the watcher's budget ended: ${names.join(', ')} still pending.` : null
}

// What a fix round is, which decides how its fixer merges main and whether a disputed CI batch is a flake: a review round, a batch the head carried over,
// a batch of CI findings only, or CI findings together with the tester's or a carried batch. A sync conflict is no CI finding.
const ROUND = { review: 'review', head: 'head', ci: 'ci', mixed: 'mixed' }
const isCiRound = (round) => round === ROUND.ci || round === ROUND.mixed
// The rules the CI reader writes itself and the watcher's "CI check <name>"; a carried batch holding one is a CI round.
const isCiFinding = (f) => isCiCheckFinding(f) || f.rule === CI_CONFLICT_RULE

const WHOLE_FILE_FINDING_RULE = `A scanner finding whose message covers the whole file (for example "in this file") is fixed at every occurrence in that file, not only at the reported line.`
const PROBE_REPORT_RULE = `a probe you saw fail and then acted on is reported before the entry that passes, and the last entry per finding is its proof`
const FOLLOWUPS_ONLY_TASK = 'There are no blocking findings; your whole task is the follow-ups below:'
const RESOLVE_CONFLICTS = `resolve conflicts so both sides' behaviour holds, and set mergeResolvedLaneConflict true when files this lane changed needed resolution`
// How a fixer resolves the merge, for every branch that merges main: a merge commit stays a pure merge, and sides that cannot both hold go back to the head.
const MERGE_RULES = `Keep both sides' intent in every hunk. The merge commit holds only conflict resolutions and regenerated generated files; adaptations to main's change and fixes the static checks ask for go in commits after the merge, and the static checks run after the last merge. ` +
  `When both sides change the meaning of the same lines incompatibly, run \`git merge --abort\`, commit nothing and answer blocked, naming the path, the hunk and both sides' intent.`

// A round without blocking findings is no integration step: a CI fixer's mergeable finding owns the merge of main.
function mergeInstruction(blocking, ciRound) {
  if (!blocking) return 'Do not merge origin/main: this round asks for the follow-ups only.'
  if (ciRound) return `Merge origin/main only for a finding whose where is "${MERGEABLE_WHERE}" (a merge commit; ${RESOLVE_CONFLICTS}). ${MERGE_RULES} For any other CI finding, fix the red in commits; when it lies outside the diff or passed on your own re-run, dispute it with your evidence (name the main commit that fixes it, if one does), commit nothing and never answer it with a merge of main: the head decides whether a merge answers it. A red the lane withheld as red on main too (a shared check, an advisory finding in a file this pull request does not change) is not in your findings and not yours to fix: change no dependency, override or lockfile for it.`
  return `Merge origin/main if it moved, before or after your fixes (a merge commit; ${RESOLVE_CONFLICTS}). ${MERGE_RULES}`
}

function ciState(proven, names) {
  if (proven) return 'green'
  return names ? `red (${names})` : 'not green'
}

// The word the history keeps for one CI read.
function ciVerdict(proven, pending) {
  if (proven) return 'GREEN'
  return pending ? 'PENDING' : 'RED'
}

// What the merge door's dry run (the ci step's door value, absent when the printer did not ask it) makes of the CI read: exit 0 accepts the red, so no red entry is a finding for a fixer;
// a refusal with Sonar green and a verdict log of only declared loosenings is the head's, since no fixer can remove a declared loosening; every other read keeps the routing of the red checks.
function withDoor(ci, { door, open, jobLog }) {
  if (!door) return ci
  if (door.code === 0) return { ...ci, doorOpens: true, failing: [], ownRed: [], verdict: DOOR_VERDICT, state: 'the merge door accepts the red' }
  const sonarRed = open.some(check => check.name === SONAR_CHECK)
  return !sonarRed && jobLog?.code === 0 && jobLog.loosenings ? { ...ci, doorRefusal: { code: door.code, line: door.err ?? '' } } : ci
}

// An advisory finding names a package and a manifest or lockfile: when the pull request does not change that path, a base that moved on caused it, so the lane withholds it as it withholds a shared check's findings.
const withheldAdvisory = (findingPath, failing, files) => failing.filter(entry => entry.advisory === true && findingPath(entry.where) !== '' && !files.includes(findingPath(entry.where)))

// The printed values, not the watcher's word, decide whether CI counts as green; null means they prove it.
function unprovenGreen({ checks, rules }) {
  if (checks.code !== 0 || !checks.count) return `no checks are listed for the pull request head (gh pr checks exited ${checks.code}: ${checks.err ?? ''})`
  return [
    ...checks.open.map(c => `check "${c.name}" is ${c.bucket}, not pass or skipping`),
    ...Object.entries(rules.required || {}).filter(([, bucket]) => bucket !== 'pass').map(([name, bucket]) => bucket === 'missing' ? `required check "${name}" is missing from the listing` : `required check "${name}" is ${bucket}, not pass`),
  ].join('; ') || null
}

// A watcher that answers red without quoting a log leaves the fixer nothing to act on; the printed listing still names the red checks.
function failedCheckFindings(openChecks = []) {
  return openChecks.filter(c => c.bucket === 'fail').map(c => ({
    where: c.name, kind: 'defect', rule: `${CI_CHECK_RULE_PREFIX}${c.name}`, text: `The check "${c.name}" is red, and the CI watcher quoted no log for it.`, evidence: `The relay's ci line lists "${c.name}" in the fail bucket; read its log with gh run view.`,
  }))
}

// Language models copy a 40-character hash unreliably (a sync step once dropped one character). A commit is
// accepted as 7 to 40 hex characters — git resolves an unambiguous prefix, and fixers often answer with the short form.
const SHA = /^[0-9a-f]{7,40}$/
// Two spellings name the same commit when the shorter is a prefix of the longer (git's own abbreviation rule).
const sameCommit = (a, b) => SHA.test(a || '') && SHA.test(b || '') && (a.startsWith(b) || b.startsWith(a))
// Whether the relayed HEAD is a merge whose first parent is base.
function mergedOnto(values, base) {
  const [firstParent, mergedIn] = values.parents.out.split('\n')
  return Boolean(mergedIn) && sameCommit(firstParent, base)
}
const percentEncoded = (text) => encodeURIComponent(text).replace(/[!'()*]/g, char => '%' + char.codePointAt(0).toString(16).toUpperCase())
// The paths as one argument of unreserved characters only, so no quoting a copier applies to the command can change it: each path percent-encoded, joined by commas, with the slash kept.
const pathsArgument = (paths) => paths.map(path => percentEncoded(path).replaceAll('%2F', '/')).join(',')
// The operator's word as one argument of unreserved characters, so the prompt's indentation and a copier's quoting cannot change it.
const wordArgument = percentEncoded
