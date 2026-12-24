import { agentAnswer } from './limit.js'
import { relativeAnswer } from './where.js'

export const QUALITY_LOG_AREA_RULE = `A quality check's log marks each area with a summary line and its entries below it: take its blocking findings only from lines marked \`!\` or \`✗\` under an area its summary does not call clean, never from a \`·\`, \`open\` or \`allowed\` entry or from any line under an area marked \`✓ ... clean\`; those entries are informational and unchanged by this pull request (a log with \`! debt 1 finding\` beside \`✓ code clean\` listing \`· src/y.py:122 ... open\` entries yields exactly one finding, the debt line).`
export const STALE_BASELINE_ENTRY_RULE = `A finding that reports an orphaned or stale entry of a baseline or allowlist file (a ratchet entry whose code no longer needs it) has where = that file and names the code path the entry points at in text.`
export const PENDING_REWATCH_RULE = `While one is missing, or a check is still pending after the watch, watch again; re-watching shares the cap of 7 watches and the 540 s timeout per watch.`
export const RATE_LIMIT_RETRY_RULE = `When a gh command is refused with "API rate limit" (primary or secondary), wait a few minutes and repeat that command inside the same cap, instead of reporting a red or missing check.`
// The rules the CI watcher writes into its findings; the lane reads a carried batch by them.
export const CI_CHECK_RULE_PREFIX = 'CI check '
// The `where` of a finding about the merge state.
export const MERGEABLE_WHERE = 'mergeable'
export const isCiCheckFinding = (f) => f.rule.startsWith(CI_CHECK_RULE_PREFIX)
export const CI_CONFLICT_RULE = 'GitHub runs no CI on a conflicting pull request'
// The rules the CI reader writes itself and the watcher's "CI check <name>"; a carried batch holding one is a CI round.
export const isCiFinding = (f) => isCiCheckFinding(f) || f.rule === CI_CONFLICT_RULE

// A job qualifies for the one re-run only when the step it failed in is listed here; any other step, or none known, never does.
const SETUP_STEPS = new Set(['Set up job'])

// A finding of a deterministic check (a size or baseline ratchet, a clone pair, lint, format, a coverage floor, a Sonar code-smell rule, a missing ID marker) carries deterministic true; the lane's record counts it as no miss only when the fixer also proves its fix changes no behaviour.
const ciFindingSchema = finding => ({ ...finding, properties: { ...finding.properties, deterministic: { type: 'boolean', description: 'true only when the check is one of: a size or baseline ratchet, a clone pair, lint, format, a coverage floor, a Sonar code-smell rule, a missing ID marker. False for a failing test, a secret or advisory scan, and a scanner bug or vulnerability finding.' }, advisory: { type: 'boolean', description: 'true only for a dependency or advisory scan finding that names a package and its manifest or lockfile path (where = that path). False for everything else.' } } })

const redCheckSchema = CI_FINDING => ({
  type: 'object',
  required: ['name', 'link', 'runId', 'jobId', 'failingStep', 'findings'],
  properties: {
    name: { type: 'string' }, link: { type: 'string' }, runId: { type: 'string' }, jobId: { type: 'string' },
    failingStep: { type: ['string', 'null'] }, findings: { type: 'array', items: CI_FINDING }, failedTests: { type: 'array', items: { type: 'string' } },
  },
})

const watchSchema = CI_FINDING => ({
  type: 'object',
  required: ['green', 'failing'],
  properties: { green: { type: 'boolean' }, failing: { type: 'array', items: CI_FINDING }, red: { type: 'array', items: redCheckSchema(CI_FINDING) } },
})

const rerunSchema = CI_FINDING => ({
  type: 'object',
  required: ['link', 'bucket', 'findings'],
  properties: { link: { type: 'string' }, bucket: { type: 'string' }, findings: { type: 'array', items: CI_FINDING } },
})

// How a red check becomes findings; the first watch and a job re-run quote the same way.
function evidenceRules(R, inWorktree) {
  return (
    `A check whose link is not an Actions job link has no job log: skip the log command and make one entry under its check name with its gh pr checks line and link as evidence. ` +
    `The evidence is the output that made the check red: run \`${inWorktree}gh run view <run-id>${R} --job <job-id> --log | sed -n '1,/##\\[error\\]/p' | tail -n 200\` and quote what it prints, leaving out each line's \`<job>\\tUNKNOWN STEP\\t<timestamp>Z \` prefix. ` +
    `It reads that job's own log up to its first ##[error] line, because for a job of a called workflow \`--log-failed\` prints the whole log with every line unlabelled, so its tail is only cleanup. ` +
    `When those lines list findings as path:line plus a rule id (such as \`sonar tests/x.py:498 - python:S5778: text\`), return one failing entry per listed finding instead: where = path:line, kind = "defect", ` +
    `text = the finding's text, rule = its rule id, evidence = that line; a \`Fix:\` line belongs to the finding above it, and the list's header count (\`N open finding(s)\`) must equal your entries. A red check without such a list stays one entry under its check name with the quoted lines as evidence. ` +
    `${QUALITY_LOG_AREA_RULE} ` +
    `${STALE_BASELINE_ENTRY_RULE} ` +
    `If the last printed line is not an ##[error] line, the job did not fail in its own steps: make one entry under its check name with the check's state and link as evidence and say the log held no error line. ` +
    `A check whose log only reports that a job it needs failed (such as \`gate job "sonar" result failure\`) is derived: leave it out when another failing entry already covers that job. A check whose first ##[error] line says that an artifact was not found (\`Artifact not found for name: <name>\`) is derived too when another check of the same run failed on its own: leave it out. When no other check failed on its own, it stays a finding, because then the missing artifact is the defect. A left-out job counts as covered, so a check that only reports failed jobs, such as the gate's verdict, is left out when each job it names has a failing entry or was left out. Never guess a cause such as flakiness; quote what the log shows. Set deterministic true on a finding only when its check is a size or baseline ratchet, a clone pair, lint, format, a coverage floor, a Sonar code-smell rule or a missing ID marker; leave it false for a failing test, a secret or advisory scan, a scanner bug or vulnerability finding, and whatever you cannot place. Set advisory true only on a dependency or advisory scan finding that names a package and its manifest or lockfile path, with where = that path; an advisory finding naming no path stays false. `
  )
}

// The watcher and the re-run run gh from the worktree unless the call names the repository.
const worktreePrefix = A => A.repo ? '' : `cd '${A.worktree}' && `

function watchCi(A) {
  const { pr, repoFlag: R, inRepo: IN_REPO, repoApi: REPO_API } = A
  const inWorktree = worktreePrefix(A)
  return agentAnswer(
    `${A.delegatedLine}\nReport CI for pull request #${pr}${IN_REPO}; change nothing in the repository. ` +
    `If \`${inWorktree}gh pr view ${pr}${R} --json mergeable --jq .mergeable\` says CONFLICTING, return green false with one failing entry: where "${MERGEABLE_WHERE}", kind "defect", text "the pull request conflicts with main", ` +
    `rule "${CI_CONFLICT_RULE}", evidence the mergeable value. Otherwise wait in the foreground — you cannot be woken later. First wait until CI has registered the head, because a just-pushed head lists no check yet: run \`${inWorktree}for i in $(seq 1 5); do [ "$(gh pr view ${pr}${R} --json mergeable --jq .mergeable 2>/dev/null)" = CONFLICTING ] && { echo CONFLICTING; break; }; [ "$(gh pr checks ${pr}${R} --json name --jq length 2>/dev/null)" -gt 0 ] 2>/dev/null && break; sleep 60; done\` (Bash timeout 600000 ms; it ends with status 0 after about 5 minutes even when no check registered). When it prints CONFLICTING, a sibling landed and GitHub runs no CI on a conflicting pull request: wait no longer and return the conflict entry above. GitHub may deliver a push late: while that command printed nothing and left no check listed, run it again, at most 4 commands in all (about 20 minutes after the push), then go on. Then run \`${inWorktree}timeout 540 gh pr checks ${pr}${R} --watch --interval 90\` (Bash timeout 600000 ms) and repeat it until it exits on its own rather than by the timeout, at most 7 times; it exits when every check listed for head has finished, but the listing shows one entry per check name, so a finished run can hide a same-named job of a run still going. After every exit read the head's workflow runs with \`${inWorktree}gh run list --commit "$(gh pr view ${pr}${R} --json headRefOid --jq .headRefOid)" --json status,name --limit 100${R}\`: while any run is not completed, watch again, whatever the listing shows. Never re-run anything: the lane decides that from the facts you return. ` +
    `When it exits on a red check, take every check in the fail bucket of \`${inWorktree}gh pr checks ${pr}${R} --json name,state,bucket,link\`, not only the first; judge only after no check is pending. green is true only when at least one check ran on head ` +
    `and every check on head succeeded; CI that has not finished is green false with an empty failing, never a failing entry; no checks at all after those 4 commands, with no run of head open, is green false with an empty failing and judged no further: the lane reports it as not driven, since a fixer cannot make GitHub deliver a push. For each check in the fail bucket: where = its name, kind = "defect", text = what failed, ` +
    `rule = "${CI_CHECK_RULE_PREFIX}<name>". Take run-id and job-id from the check's link (the link ends …/actions/runs/<run-id>/job/<job-id>). ` +
    `Also return each such check once in red: name, its link as printed, runId, jobId (empty strings when the link is not an Actions job link), findings = the entries you made for that check, and failingStep = the name of the first step whose conclusion is failure in \`${inWorktree}gh run view <run-id>${R} --json jobs --jq '.jobs[]|select(.databaseId==<job-id>)|[.steps[]|select(.conclusion=="failure")|.name][0]'\` (null when it prints nothing or you cannot read it), and failedTests = the name of each test the job log reports as failed, as the log prints it (pytest \`FAILED <node id>\`, node \`not ok <n> - <name>\` or \`✖ <name>\`; the name excludes a trailing TAP \`# ...\` comment, the spec \`(<n>ms)\` duration and the pytest \` - <message>\`), empty when the log lists none; failing is all findings together. ` +
    evidenceRules(R, inWorktree) +
    `Read the required contexts of the base branch only to pace the wait: \`${inWorktree}gh api ${REPO_API}/rules/branches/<base> --jq '[.[]|select(.type=="required_status_checks")|.parameters.required_status_checks[].context]'\`, ` +
    `the base is \`${inWorktree}gh pr view ${pr}${R} --json baseRefName --jq .baseRefName\`. The lane reads them again itself, so neither what you read nor its error is returned or judged; when the read fails, wait as if no required context were missing. ` +
    `A required context that is missing from \`${inWorktree}gh pr checks ${pr}${R} --json name,bucket\` is pending, never failed: a check such as a verdict that waits on others appears only after they finish, also when every run of head has completed. ${PENDING_REWATCH_RULE} A watch that exits at once because nothing is pending does not wait: sleep 60 seconds before listing again (Bash timeout 600000 ms, at most 9 rounds per command, at most 3 commands). When that bound ends with a required context still missing or a check still pending, answer green false with an empty failing and judge nothing further; the lane reports it as not driven and names the context. ` +
    `${RATE_LIMIT_RETRY_RULE}`,
    { label: `ci-${A.n}`, phase: 'Test and CI', schema: watchSchema(ciFindingSchema(A.finding)), ...A.mechanical })
}

function rerunJob(A, red, index) {
  const { pr, repoFlag: R, inRepo: IN_REPO } = A
  const inWorktree = worktreePrefix(A)
  return agentAnswer(
    `${A.delegatedLine}\nRe-run one job of pull request #${pr}${IN_REPO} once and report its check; change nothing in the repository. Wait in the foreground — you cannot be woken later. ` +
    `The job is check "${red.name}", run ${red.runId}, job ${red.jobId}. GitHub may refuse a job re-run while its run is still in progress: if \`${inWorktree}gh run view ${red.runId}${R} --json status --jq .status\` is not completed, wait with \`${inWorktree}gh run watch ${red.runId}${R} --exit-status --interval 90\` (Bash timeout 600000 ms, repeat while the run is not completed, at most 3 times). ` +
    `Then run \`${inWorktree}gh run rerun ${red.runId}${R} --job ${red.jobId}\` once; never re-run anything else and never a second time. Then run \`${inWorktree}timeout 540 gh pr checks ${pr}${R} --watch --interval 90\` (Bash timeout 600000 ms) and repeat it until it exits on its own, at most 5 times. ` +
    `Return the link of check "${red.name}" as \`${inWorktree}gh pr checks ${pr}${R} --json name,bucket,link\` prints it after that, and its bucket. If its bucket is fail, ` +
    `return findings for it: each entry has kind = "defect" and rule = "${CI_CHECK_RULE_PREFIX}${red.name}" unless the log lists findings with their own rule ids. Otherwise findings is empty. ` +
    evidenceRules(R, inWorktree),
    { label: `ci-${A.n}-rerun-${index + 1}`, phase: 'Test and CI', schema: rerunSchema(ciFindingSchema(A.finding)), ...A.mechanical })
}

const canRerun = red => SETUP_STEPS.has(red.failingStep) && Boolean(red.runId) && Boolean(red.jobId)

// The lane hands back the red jobs of a watch whose findings its fixer disputed as flakes: they are re-run once, without a new watch.
async function rerunAll(A, red) {
  const reruns = await Promise.all(red.map((one, index) => rerunJob(A, one, index)))
  const failing = red.flatMap((one, index) => afterRerun(one, reruns[index]))
  return { green: failing.length === 0, failing, red: [], reran: true }
}

async function ciFindings(A) {
  if (A.rerun?.length) return await rerunAll(A, A.rerun)
  const first = await watchCi(A)
  if (!first) return null
  const { red = [], ...answer } = first
  if (answer.green || !red.length || !red.every(canRerun)) return { ...answer, red }
  return await rerunAll(A, red)
}

// Watches the CI of one pull request and returns whether it went green with the failing checks quoted; the lane reads the listing itself.
export async function laneCi(A) {
  return relativeAnswer(await ciFindings(A), A.roots)
}

// The first finding stands unless the re-run reached the check, which shows as another link.
function afterRerun(red, rerun) {
  if (!rerun || rerun.link === red.link) return red.findings
  if (rerun.bucket === 'pass') return []
  return rerun.findings.length ? rerun.findings : red.findings
}
