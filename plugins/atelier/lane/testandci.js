// The functions of the test and CI steps, whose order main.js holds: starting and judging the tester, watching CI and the stops they end in.

import { laneCi } from './ci.js'
import { readCi } from './ciread.js'
import { restCheckActions } from './pullrequest.js'
import { storedRecording } from './recording.js'
import { commandRequest, pathsArgument } from './relay.js'
import { landingRunText, openResult, runForm, storeProvenPoint } from './result.js'
import { A, E2E_AFTER_CI, IN_REPO, MECHANICAL, R, REPO_API, TAG, claudeRole, run } from './run.js'
import { BLOCKING_LINE, FINDING, REPORTED_FOLLOWUP, findingPath } from './schemas.js'
import { startedStages } from './segment.js'
import { DELEGATED_LINE, laneFacts, printedLine, relay, runPart } from './step.js'
import { surfaceTesterFacts, surfaced } from './surface.js'
import { fixRangeOfTest, laneTest, provenOnTip, recordUsableTest, takePendingTest, trackTest, unusableTesterReason } from './test.js'

let testCalls = 0
let lockRetried = false

// laneTest returns the tester's answer, null when both agents ended without a result, or a problem the lane stops on.
const explore = (n, fixRange, ciRead) => runPart('lane-test', laneTest, { fixRange, ciRead, repoFlag: R, delegatedLine: DELEGATED_LINE, n, pr: run.pr, tip: run.tip, worktree: A.worktree, repoApi: REPO_API, roots: run.checkoutRoots, scratch: A.scratch, tag: TAG, e2e: A.e2e, removeTesterTrees: (prefix) => relay(commandRequest({ label: `untree-${n}`, phase: 'Test and CI', step: 'untree', relayArgs: [prefix, 'untree'], nonce: 'untree', facts: laneFacts() })), contract: A.contract, laneFacts: laneFacts(), surfaceFacts: surfaceTesterFacts(), surfaced: surfaced(), blockingLine: BLOCKING_LINE, finding: FINDING, followup: REPORTED_FOLLOWUP, routing: claudeRole('test') })
// The paths the watcher's findings name; the printer keeps those among the pull request's changed files.
const findingPaths = (failing = []) => [...new Set(failing.map(finding => findingPath(finding.where)).filter(Boolean))]
// The stop's reason names the shared checks and the withheld advisory findings; both are red on main too and fixed there.
const withheldPath = (withheld, where) => { const rules = withheld.filter(finding => finding.where === where).map(finding => finding.rule).filter(Boolean); return `"${where}"` + (rules.length ? ` (${rules.join(', ')})` : '') }
export const redOnMainReason = (shared, withheld) => [
  shared.length && `the CI check(s) ${shared.map(name => '"' + name + '"').join(', ')} are red on the base branch tip too`,
  withheld.length && `the advisory finding(s) ${[...new Set(withheld.map(finding => finding.where))].map(where => withheldPath(withheld, where)).join(', ')} name a path this pull request does not change`,
].filter(Boolean).join(', and ') + ': red on main too, fix it on main, then start a new run with pr and tip; no fixer was launched. If this lane\'s item is that repair, add fixFirst.'
// A door that refuses a red of declared loosenings alone: no fixer can remove it, so the head acts on the door's own line.
export const doorRefusalReason = ({ code, line }) => {
  const refusedWith = line ? `exit ${code}: ${line}` : `exit ${code}`
  const goOn = provenOnTip() ? `${landingRunText()}, as the Awaiting-head results of lane.md give; a lane behind main starts a new run with pr and tip` : `start a new run with ${runForm()}`
  return `the red checks are the quality verdict alone, red because the diff holds only declared loosenings, and quality's merge door, asked with --dry-run, refused it (${refusedWith}), so no fixer was launched. Remove the cause the line names, then ${goOn}. A repository whose gate pin is below quality v0.29.0 has no --head and answers no pull request <sha>, so its pin moves first.`
}
// The relay's read of the CI values; when it read the pull request view, with what those values say, or the bare problem reading them threw in place of the read.
async function readCiValues(request, judged) {
  const read = await relay(request)
  if (!read || read.problem || read.values.view.code !== 0) return read
  const ci = await runPart('lane-relay', readCi, { values: read.values, ...judged })
  return ci.problem ? ci : { ...read, ci }
}
export async function watchCi(n, rerun) {
  const watched = await runPart('lane-ci', laneCi, { delegatedLine: DELEGATED_LINE, pr: run.pr, n, rerun, repo: A.repo, repoFlag: R, inRepo: IN_REPO, repoApi: REPO_API, worktree: A.worktree, roots: run.checkoutRoots, finding: FINDING, mechanical: MECHANICAL })
  if (!watched || watched.problem) return watched
  const nonce = `ci-${n}-${run.tip}`
  const sentPaths = findingPaths(watched.failing)
  const read = await readCiValues(commandRequest({ label: `ci-read-${n}`, phase: 'Test and CI', step: 'ci', relayArgs: [run.pr, A.repo || '', pathsArgument(sentPaths), nonce], nonce, facts: laneFacts() }), { sentPaths, watched, rerun: Boolean(rerun) })
  if (!read) return { problem: 'ended without reading the CI values' }
  if (read.problem) return { problem: `read the CI values, but their relay line ${read.problem}${printedLine(read)}` }
  if (read.unreachable) return { unreachable: read.unreachable }
  const { view } = read.values
  if (view.code !== 0) return { problem: `could not read the pull request: gh api pulls exited ${view.code}: ${view.err ?? ''}` }
  return { ...watched, ...read.ci }
}

// The stop for a CI read that settles neither way: when to start a new run and, on a proven tip, the head's way without one.
export function pendingStop(read, newRunOnce = 'CI has finished') {
  return openResult('awaiting-head', 'ci', { reason: `${read} Start a new run with ${runForm()} once ${newRunOnce}.`, ...(provenOnTip() && { requiredHeadActions: restCheckActions() }) })
}
// What the CI step read at this tip, for a tester that starts after it: the state and the red checks with their run and job ids.
function ciReadOf(ci) {
  const redChecks = ci.red.map(job => '"' + job.name + '" (run ' + (job.runId || 'none') + ', job ' + (job.jobId || 'none') + ')')
  const red = redChecks.length ? ` Red checks: ${redChecks.join(', ')}.` : ''
  return `CI at ${run.tip} has finished and the CI step read it: ${ci.state}.${red}`
}
export function startTest(ci) {
  startedStages.test = true
  run.needTest = false
  run.productionSinceTest = false
  trackTest(run.tip, explore(testCalls++, fixRangeOfTest(), E2E_AFTER_CI ? ciReadOf(ci) : undefined))
}
// Judges the pending tester's answer; returns the result that stops the lane, or undefined. A lock-busy answer is retried once, awaited when CI has nothing of its own to fix.
export async function settleTest(ci, awaitRetry = true) {
  let e2e = await takePendingTest()
  if (e2e?.verdict === 'failed' && e2e.lockBusy && !lockRetried) {
    lockRetried = true
    log('the load stayed above the limit; trying the end-to-end test once more')
    startTest(ci)
    if (!awaitRetry) return
    e2e = await takePendingTest()
  }
  const unusable = unusableTesterReason(e2e)
  if (unusable && e2e?.lockBusy && e2e.verdict === 'failed') {
    return openResult('awaiting-head', 'test', { reason: `load wait: the load stayed above the limit for both tries, so the end-to-end test did not run; CI of this round: ${ci && !ci.problem && !ci.unreachable ? ci.state : 'not readable'}. Start a new run with pr and tip once the load falls.` })
  }
  if (unusable) return openResult('failed', 'test', { reason: unusable })
  recordUsableTest(e2e, await storedRecording(e2e, relay))
  // A PASS on a tip a fix has since changed in production is stale: a new tester runs on the current tip.
  if (run.productionSinceTest) run.needTest = true
  if (e2e.verdict === 'PASS') return await storeProvenPoint()
}
